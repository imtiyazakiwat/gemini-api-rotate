import { NextRequest } from "next/server";
import { resolveProxyKey } from "./auth";
import { selectKey, reportSuccess, reportFailure } from "./rotation";
import { writeUsage, bumpProxyKey } from "./usage";
import type { UsageLog } from "./types";

/**
 * OpenAI-compatible proxy.
 *
 * Rather than hand-rolling an OpenAI <-> Gemini translation layer, this forwards
 * transparently to Google's own OpenAI compatibility surface:
 *
 *   https://generativelanguage.googleapis.com/v1beta/openai/*
 *
 * Google performs the translation, so responses are exactly OpenAI-shaped and
 * every endpoint Google supports works for free: chat/completions (streaming,
 * function calling, vision, audio, structured output, reasoning_effort),
 * embeddings, models, images/generations, videos, batches.
 *
 * What this layer adds on top:
 *   - Caller auth via the app's own proxy tokens (Authorization: Bearer ...).
 *   - Upstream Gemini key rotation with cooldown on quota errors.
 *   - Usage/token analytics, including for streamed responses.
 *   - OpenAI-shaped error envelopes even when the failure originates here.
 *
 * Client usage:
 *   base_url = https://<your-app>/v1
 *   api_key  = <your proxy token>
 */

const OPENAI_UPSTREAM = "https://generativelanguage.googleapis.com/v1beta/openai";

/** Max distinct upstream keys to try before giving up on quota errors. */
const MAX_ATTEMPTS = Number(process.env.MAX_ROTATE_ATTEMPTS || 4);

/**
 * Leading path segments to discard. Clients configure base URLs inconsistently
 * (".../v1", ".../v1/", ".../api/openai/v1"), so a duplicated version prefix is
 * common and harmless to absorb.
 */
const STRIPPABLE_PREFIXES = new Set(["v1", "v1beta", "openai"]);

/** Request headers that must not be relayed upstream. */
const BLOCKED_REQUEST_HEADERS = new Set([
  "authorization",
  "x-goog-api-key",
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "cookie",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
]);

const ALLOWED_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";

// ------------------------------- Public API -------------------------------

/**
 * Handle a request against the OpenAI-compatible surface.
 * `segments` is the catch-all path, e.g. ["chat", "completions"].
 */
export async function handleOpenAIRequest(
  req: NextRequest,
  segments: string[]
): Promise<Response> {
  const started = Date.now();
  const path = normalizePath(segments);

  if (!path) {
    return cors(
      req,
      openAIError(
        "Unknown endpoint. Use this URL as your OpenAI base_url, e.g. POST /chat/completions.",
        404,
        "unknown_url"
      )
    );
  }

  // 1. Authenticate the caller with their proxy token.
  const auth = await resolveProxyKey(req);
  if (!auth) {
    return cors(
      req,
      openAIError(
        "Incorrect API key provided. Check the API key used against this proxy.",
        401,
        "invalid_api_key"
      )
    );
  }
  const { uid, proxyKey } = auth;

  // 2. Read the body once so it can be replayed across rotation attempts.
  const prepared = await prepareRequest(req);
  const model = prepared.model;
  /** Only requests that name a model belong in per-model analytics. */
  const logUsage = model !== null;

  const triedKeyIds = new Set<string>();
  let lastErr = "No upstream keys available.";
  let lastStatus = 503;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const selected = await selectKey(uid);

    if (!selected) {
      const message =
        triedKeyIds.size > 0
          ? "All upstream keys are rate-limited. Try again later."
          : "No upstream Gemini keys configured.";
      if (logUsage) {
        await writeUsage(uid, {
          api: "openai",
          model: model!,
          stream: prepared.stream,
          upstreamKeyId: null,
          proxyKeyId: proxyKey.id,
          status: 429,
          ok: false,
          latencyMs: Date.now() - started,
          error: message,
        });
      }
      return cors(req, openAIError(message, 429, "insufficient_quota"));
    }

    // Rotation handed back a key we already tried — stop rather than spin.
    if (triedKeyIds.has(selected.id)) break;
    triedKeyIds.add(selected.id);

    let upstream: Response;
    try {
      // The body is always fully buffered, so no `duplex` option is needed.
      upstream = await fetch(buildUpstreamUrl(req, path), {
        method: req.method,
        headers: buildUpstreamHeaders(req, selected.apiKey),
        body: prepared.body,
      });
    } catch (e) {
      lastErr = e instanceof Error ? e.message : "Upstream fetch failed.";
      lastStatus = 502;
      await reportFailure(uid, selected.id, 502, lastErr);
      continue;
    }

    // Quota / capacity errors: cool this key down and rotate to the next.
    if (upstream.status === 429 || upstream.status === 503) {
      lastErr = (await upstream.text()).slice(0, 500);
      lastStatus = upstream.status;
      await reportFailure(uid, selected.id, upstream.status, lastErr);
      continue;
    }

    // Other non-2xx are the caller's problem (bad model, malformed body...).
    // Surface them as-is rather than burning through the key pool.
    if (!upstream.ok) {
      const errText = await upstream.text();
      await reportFailure(uid, selected.id, upstream.status, errText);
      await bumpProxyKey(uid, proxyKey.id);
      if (logUsage) {
        await writeUsage(uid, {
          api: "openai",
          model: model!,
          stream: prepared.stream,
          upstreamKeyId: selected.id,
          proxyKeyId: proxyKey.id,
          status: upstream.status,
          ok: false,
          latencyMs: Date.now() - started,
          error: errText.slice(0, 500),
        });
      }
      return cors(req, normalizeUpstreamError(errText, upstream.status));
    }

    // Success.
    await reportSuccess(uid, selected.id);
    await bumpProxyKey(uid, proxyKey.id);

    if (prepared.stream && upstream.body) {
      return cors(
        req,
        streamResponse(upstream, {
          uid,
          model: model ?? "unknown",
          proxyKeyId: proxyKey.id,
          upstreamKeyId: selected.id,
          started,
          stripInjectedUsage: prepared.usageInjected,
          logUsage,
        })
      );
    }

    const buf = await upstream.arrayBuffer();
    if (logUsage) {
      await writeUsage(uid, {
        api: "openai",
        model: model!,
        stream: false,
        upstreamKeyId: selected.id,
        proxyKeyId: proxyKey.id,
        status: 200,
        ok: true,
        latencyMs: Date.now() - started,
        ...parseJsonUsage(buf, upstream.headers.get("content-type")),
      });
    }
    return cors(
      req,
      new Response(buf, {
        status: upstream.status,
        headers: {
          "content-type": upstream.headers.get("content-type") || "application/json",
        },
      })
    );
  }

  // Every attempt failed.
  if (logUsage) {
    await writeUsage(uid, {
      api: "openai",
      model: model!,
      stream: prepared.stream,
      upstreamKeyId: null,
      proxyKeyId: proxyKey.id,
      status: lastStatus,
      ok: false,
      latencyMs: Date.now() - started,
      error: lastErr,
    });
  }
  return cors(
    req,
    openAIError(
      "All upstream keys exhausted or rate-limited. Try again later.",
      lastStatus,
      lastStatus === 429 ? "insufficient_quota" : null
    )
  );
}

/** CORS preflight response for the OpenAI surface. */
export function corsPreflight(req: NextRequest): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

// ------------------------------ Request prep ------------------------------

interface PreparedRequest {
  /** Bytes to send upstream, replayable across attempts. */
  body: ArrayBuffer | undefined;
  /** Model named in the body, when there is one. */
  model: string | null;
  stream: boolean;
  /** True when we added stream_options.include_usage ourselves. */
  usageInjected: boolean;
}

/**
 * Buffer the request body and inspect it for `model` / `stream`.
 *
 * Bodies are kept as raw bytes so multipart uploads (e.g. /videos) survive
 * untouched. JSON bodies get one tweak: when streaming without
 * `stream_options.include_usage`, we switch it on so token counts reach the
 * analytics tap. The extra usage-only chunk it produces is stripped back out of
 * the client stream, so callers see exactly what they asked for.
 */
async function prepareRequest(req: NextRequest): Promise<PreparedRequest> {
  if (req.method === "GET" || req.method === "HEAD") {
    return { body: undefined, model: null, stream: false, usageInjected: false };
  }

  const raw = await req.arrayBuffer();
  if (raw.byteLength === 0) {
    return { body: undefined, model: null, stream: false, usageInjected: false };
  }

  const contentType = req.headers.get("content-type") || "";
  if (!contentType.includes("json")) {
    // Multipart / binary: forward verbatim, no introspection.
    return { body: raw, model: null, stream: false, usageInjected: false };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
  } catch {
    return { body: raw, model: null, stream: false, usageInjected: false };
  }
  if (parsed === null || typeof parsed !== "object") {
    return { body: raw, model: null, stream: false, usageInjected: false };
  }

  const model = typeof parsed.model === "string" ? parsed.model : null;
  const stream = parsed.stream === true;

  if (!stream) {
    return { body: raw, model, stream: false, usageInjected: false };
  }

  const streamOptions = parsed.stream_options as { include_usage?: boolean } | undefined;
  if (streamOptions?.include_usage === true) {
    // Caller wants usage chunks; pass through and don't strip anything.
    return { body: raw, model, stream: true, usageInjected: false };
  }

  parsed.stream_options = { ...(streamOptions ?? {}), include_usage: true };
  const encoded = new TextEncoder().encode(JSON.stringify(parsed));
  // Copy into a standalone ArrayBuffer so the type matches exactly.
  const body = encoded.buffer.slice(
    encoded.byteOffset,
    encoded.byteOffset + encoded.byteLength
  ) as ArrayBuffer;
  return { body, model, stream: true, usageInjected: true };
}

/** Drop duplicated version prefixes and rejoin, e.g. ["v1","chat"] -> "chat". */
function normalizePath(segments: string[]): string {
  const out = segments.filter((s) => s.length > 0);
  while (out.length > 0 && STRIPPABLE_PREFIXES.has(out[0])) out.shift();
  return out.join("/");
}

function buildUpstreamUrl(req: NextRequest, path: string): string {
  const url = new URL(`${OPENAI_UPSTREAM}/${path}`);
  req.nextUrl.searchParams.forEach((value, key) => {
    if (key === "key") return; // never leak the caller's proxy token upstream
    url.searchParams.set(key, value);
  });
  return url.toString();
}

/**
 * Relay the caller's headers, swapping their proxy token for the rotated
 * upstream Gemini key. Google's OpenAI surface authenticates via Bearer header
 * only — the `?key=` form used by the native API is not accepted there.
 */
function buildUpstreamHeaders(req: NextRequest, apiKey: string): Headers {
  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (BLOCKED_REQUEST_HEADERS.has(key.toLowerCase())) return;
    headers.set(key, value);
  });
  headers.set("authorization", `Bearer ${apiKey}`);
  return headers;
}

// ------------------------------- Streaming --------------------------------

interface StreamMeta {
  uid: string;
  model: string;
  proxyKeyId: string;
  upstreamKeyId: string;
  started: number;
  stripInjectedUsage: boolean;
  logUsage: boolean;
}

/**
 * Relay an SSE stream event-by-event, tapping token usage on the way through.
 *
 * Events are re-emitted byte-for-byte. The only event that can be dropped is a
 * usage-only chunk (`choices: []` plus `usage`) that exists solely because we
 * injected `include_usage`.
 */
function streamResponse(upstream: Response, meta: StreamMeta): Response {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  let usage: UsageTokens = { promptTokens: null, candidatesTokens: null, totalTokens: null };

  /** Returns the text to forward, or null to drop the event. */
  const handleEvent = (rawEvent: string): string | null => {
    const dataLines = rawEvent
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice("data:".length).trim());
    if (dataLines.length === 0) return rawEvent;

    const payload = dataLines.join("\n");
    if (payload === "" || payload === "[DONE]") return rawEvent;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return rawEvent; // not JSON we understand; forward untouched
    }
    if (obj === null || typeof obj !== "object") return rawEvent;

    const chunkUsage = obj.usage;
    if (chunkUsage && typeof chunkUsage === "object") {
      usage = readOpenAIUsage(chunkUsage as Record<string, unknown>);
      const choices = obj.choices;
      if (meta.stripInjectedUsage && Array.isArray(choices) && choices.length === 0) {
        return null; // this chunk only exists because we asked for it
      }
    }
    return rawEvent;
  };

  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      // SSE events are separated by a blank line.
      for (;;) {
        const match = /\r?\n\r?\n/.exec(buffer);
        if (!match) break;
        const end = match.index + match[0].length;
        const rawEvent = buffer.slice(0, end);
        buffer = buffer.slice(end);
        const kept = handleEvent(rawEvent);
        if (kept !== null) controller.enqueue(encoder.encode(kept));
      }
    },
    async flush(controller) {
      buffer += decoder.decode();
      if (buffer.length > 0) {
        const kept = handleEvent(buffer);
        if (kept !== null) controller.enqueue(encoder.encode(kept));
      }
      if (meta.logUsage) {
        await writeUsage(meta.uid, {
          api: "openai",
          model: meta.model,
          stream: true,
          upstreamKeyId: meta.upstreamKeyId,
          proxyKeyId: meta.proxyKeyId,
          status: 200,
          ok: true,
          latencyMs: Date.now() - meta.started,
          ...usage,
        });
      }
    },
  });

  return new Response(upstream.body!.pipeThrough(transform), {
    status: 200,
    headers: {
      "content-type": upstream.headers.get("content-type") || "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  });
}

// -------------------------------- Usage -----------------------------------

type UsageTokens = Pick<UsageLog, "promptTokens" | "candidatesTokens" | "totalTokens">;

/** Map OpenAI's usage object onto the app's UsageLog token fields. */
function readOpenAIUsage(usage: Record<string, unknown>): UsageTokens {
  return {
    promptTokens: intOrNull(usage.prompt_tokens),
    candidatesTokens: intOrNull(usage.completion_tokens),
    totalTokens: intOrNull(usage.total_tokens),
  };
}

/** Pull usage out of a buffered JSON response body. */
function parseJsonUsage(buf: ArrayBuffer, contentType: string | null): UsageTokens {
  const empty: UsageTokens = { promptTokens: null, candidatesTokens: null, totalTokens: null };
  if (contentType && !contentType.includes("json")) return empty;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(buf)) as Record<string, unknown>;
    const usage = parsed?.usage;
    if (usage && typeof usage === "object") {
      return readOpenAIUsage(usage as Record<string, unknown>);
    }
  } catch {
    /* body wasn't JSON — nothing to record */
  }
  return empty;
}

function intOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

// -------------------------------- Errors ----------------------------------

/** OpenAI's `error.type` values, keyed by HTTP status. */
function errorType(status: number): string {
  if (status === 429) return "rate_limit_error";
  if (status === 401) return "authentication_error";
  if (status === 403) return "permission_error";
  if (status === 404) return "invalid_request_error";
  if (status >= 500) return "server_error";
  return "invalid_request_error";
}

/** Build an OpenAI-shaped error envelope. */
function openAIError(message: string, status: number, code: string | null = null): Response {
  const body = {
    error: { message, type: errorType(status), param: null, code },
  };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Google's compatibility layer mostly returns OpenAI-shaped errors, but some
 * failures come back in the native Gemini shape
 * (`{ error: { code, message, status } }`). Reshape those so SDK error handling
 * behaves, while keeping the upstream message intact.
 */
function normalizeUpstreamError(text: string, status: number): Response {
  try {
    const parsed = JSON.parse(text) as {
      error?: { message?: string; type?: string; code?: unknown; status?: string; param?: unknown };
    };
    const err = parsed?.error;
    if (err && typeof err.type === "string") {
      // Already OpenAI-shaped — pass through untouched.
      return new Response(text, {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    if (err && typeof err.message === "string") {
      const code = typeof err.status === "string" ? err.status : null;
      return openAIError(err.message, status, code);
    }
  } catch {
    /* not JSON */
  }
  return openAIError(text.slice(0, 500) || "Upstream request failed.", status);
}

// --------------------------------- CORS -----------------------------------

function corsHeaders(req: NextRequest): Record<string, string> {
  // Echo requested headers so OpenAI SDK telemetry headers (x-stainless-*)
  // survive preflight.
  const requested = req.headers.get("access-control-request-headers");
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": ALLOWED_METHODS,
    "Access-Control-Allow-Headers": requested || "Content-Type, Authorization, OpenAI-Organization, OpenAI-Project",
    "Access-Control-Max-Age": "86400",
  };
}

function cors(req: NextRequest, response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders(req))) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
