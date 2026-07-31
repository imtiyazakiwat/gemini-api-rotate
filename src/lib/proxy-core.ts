import { NextRequest } from "next/server";
import { resolveProxyKey } from "./auth";
import { selectKey, reportSuccess, reportFailure } from "./rotation";
import { proxyCol, usageCol } from "./store";
import { FieldValue } from "firebase-admin/firestore";
import type { UsageLog } from "./types";

const GEMINI_BASE = "https://generativelanguage.googleapis.com";

/** Max distinct upstream keys to try before giving up on quota errors. */
const MAX_ATTEMPTS = Number(process.env.MAX_ROTATE_ATTEMPTS || 4);

interface ForwardOpts {
  /** Gemini path after the version, e.g. "models/gemini-2.0-flash:generateContent". */
  geminiPath: string;
  apiVersion: string; // "v1beta" | "v1"
  stream: boolean;
}

function jsonError(message: string, status: number): Response {
  return new Response(
    JSON.stringify({ error: { message, code: status, status: statusText(status) } }),
    { status, headers: { "content-type": "application/json" } }
  );
}

function statusText(code: number): string {
  switch (code) {
    case 400: return "INVALID_ARGUMENT";
    case 401: return "UNAUTHENTICATED";
    case 403: return "PERMISSION_DENIED";
    case 404: return "NOT_FOUND";
    case 429: return "RESOURCE_EXHAUSTED";
    case 503: return "UNAVAILABLE";
    default: return "INTERNAL";
  }
}

function modelFromPath(geminiPath: string): string {
  // "models/gemini-2.0-flash:generateContent" -> "gemini-2.0-flash"
  const m = geminiPath.match(/models\/([^:]+)/);
  return m ? m[1] : "unknown";
}

/** Build the upstream Gemini URL preserving non-key query params. */
function buildUpstreamUrl(req: NextRequest, apiVersion: string, geminiPath: string, apiKey: string, stream: boolean): string {
  const url = new URL(`${GEMINI_BASE}/${apiVersion}/${geminiPath}`);
  // Forward client query params except auth keys.
  req.nextUrl.searchParams.forEach((v, k) => {
    if (k === "key") return;
    url.searchParams.set(k, v);
  });
  url.searchParams.set("key", apiKey);
  if (stream && !url.searchParams.has("alt")) url.searchParams.set("alt", "sse");
  return url.toString();
}

/**
 * Core proxy forwarder. Authenticates the proxy key, then selects an upstream
 * Gemini key and forwards the request, rotating on quota/rate-limit errors.
 */
export async function forwardToGemini(req: NextRequest, opts: ForwardOpts): Promise<Response> {
  const started = Date.now();

  // 1. Authenticate caller via their proxy token.
  const auth = await resolveProxyKey(req);
  if (!auth) return jsonError("Invalid or missing API key.", 401);
  const { uid, proxyKey } = auth;

  // 2. Read body once (non-GET) so we can replay across retries.
  let bodyText: string | undefined;
  if (req.method !== "GET" && req.method !== "HEAD") {
    bodyText = await req.text();
  }

  const model = modelFromPath(opts.geminiPath);
  const triedKeyIds = new Set<string>();
  let lastErr = "No upstream keys available.";
  let lastStatus = 503;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const selected = await selectKey(uid);
    if (!selected) {
      // All keys cooling/disabled or none configured.
      await writeUsage(uid, {
        model, stream: opts.stream, upstreamKeyId: null, proxyKeyId: proxyKey.id,
        status: 429, ok: false, latencyMs: Date.now() - started,
        error: "All upstream keys are cooling or unavailable.",
      });
      return jsonError(
        triedKeyIds.size > 0
          ? "All upstream keys are rate-limited. Try again later."
          : "No upstream Gemini keys configured.",
        429
      );
    }

    // Avoid spinning on the same key if rotation returns it again.
    if (triedKeyIds.has(selected.id)) {
      break;
    }
    triedKeyIds.add(selected.id);

    const upstreamUrl = buildUpstreamUrl(req, opts.apiVersion, opts.geminiPath, selected.apiKey, opts.stream);

    let upstream: Response;
    try {
      upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers: { "content-type": "application/json" },
        body: bodyText,
      });
    } catch (e) {
      lastErr = e instanceof Error ? e.message : "Upstream fetch failed.";
      lastStatus = 502;
      await reportFailure(uid, selected.id, 502, lastErr);
      continue;
    }

    // Quota / rate-limit / server errors -> cool key and rotate.
    if (upstream.status === 429 || upstream.status === 503) {
      const errText = await upstream.text();
      lastErr = errText.slice(0, 500);
      lastStatus = upstream.status;
      await reportFailure(uid, selected.id, upstream.status, errText);
      continue;
    }

    // Other non-2xx (400/403/404...) are client errors — don't rotate, return as-is.
    if (!upstream.ok) {
      const errText = await upstream.text();
      await reportFailure(uid, selected.id, upstream.status, errText);
      await bumpProxyKey(uid, proxyKey.id);
      await writeUsage(uid, {
        model, stream: opts.stream, upstreamKeyId: selected.id, proxyKeyId: proxyKey.id,
        status: upstream.status, ok: false, latencyMs: Date.now() - started,
        error: errText.slice(0, 500),
      });
      return new Response(errText, {
        status: upstream.status,
        headers: { "content-type": upstream.headers.get("content-type") || "application/json" },
      });
    }

    // Success.
    await reportSuccess(uid, selected.id);
    await bumpProxyKey(uid, proxyKey.id);

    if (opts.stream) {
      return streamResponse(upstream, {
        uid, model, proxyKeyId: proxyKey.id, upstreamKeyId: selected.id, started,
      });
    }

    const text = await upstream.text();
    const usage = parseUsage(text);
    await writeUsage(uid, {
      model, stream: false, upstreamKeyId: selected.id, proxyKeyId: proxyKey.id,
      status: 200, ok: true, latencyMs: Date.now() - started, ...usage,
    });
    return new Response(text, {
      status: 200,
      headers: { "content-type": upstream.headers.get("content-type") || "application/json" },
    });
  }

  // Exhausted attempts.
  await writeUsage(uid, {
    model, stream: opts.stream, upstreamKeyId: null, proxyKeyId: proxyKey.id,
    status: lastStatus, ok: false, latencyMs: Date.now() - started, error: lastErr,
  });
  return jsonError("All upstream keys exhausted or rate-limited. Try again later.", lastStatus);
}

/** Pipe an SSE stream straight through while tapping it for token usage. */
function streamResponse(
  upstream: Response,
  meta: { uid: string; model: string; proxyKeyId: string; upstreamKeyId: string; started: number }
): Response {
  const decoder = new TextDecoder();
  let buffered = "";

  const transform = new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      try { buffered += decoder.decode(chunk, { stream: true }); } catch { /* binary safety */ }
    },
    async flush() {
      const usage = parseUsage(buffered);
      await writeUsage(meta.uid, {
        model: meta.model, stream: true, upstreamKeyId: meta.upstreamKeyId,
        proxyKeyId: meta.proxyKeyId, status: 200, ok: true,
        latencyMs: Date.now() - meta.started, ...usage,
      });
    },
  });

  return new Response(upstream.body?.pipeThrough(transform), {
    status: 200,
    headers: {
      "content-type": upstream.headers.get("content-type") || "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "connection": "keep-alive",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, x-goog-api-key",
    },
  });
}

/** Best-effort extraction of usageMetadata from a JSON or SSE response body. */
function parseUsage(text: string): Pick<UsageLog, "promptTokens" | "candidatesTokens" | "totalTokens"> {
  let prompt: number | null = null, cand: number | null = null, total: number | null = null;
  // Find the last usageMetadata occurrence (final chunk has cumulative totals).
  const matches = [...text.matchAll(/"usageMetadata"\s*:\s*\{[^}]*\}/g)];
  const last = matches[matches.length - 1]?.[0];
  if (last) {
    prompt = num(last, "promptTokenCount");
    cand = num(last, "candidatesTokenCount");
    total = num(last, "totalTokenCount");
  }
  return { promptTokens: prompt, candidatesTokens: cand, totalTokens: total };
}

function num(s: string, field: string): number | null {
  const m = s.match(new RegExp(`"${field}"\\s*:\\s*(\\d+)`));
  return m ? Number(m[1]) : null;
}

async function bumpProxyKey(uid: string, proxyKeyId: string) {
  await proxyCol(uid).doc(proxyKeyId).set(
    { requestCount: FieldValue.increment(1), lastUsedAt: Date.now() },
    { merge: true }
  ).catch(() => { /* non-fatal */ });
}

async function writeUsage(
  uid: string,
  partial: Omit<UsageLog, "id" | "ts" | "promptTokens" | "candidatesTokens" | "totalTokens" | "error"> &
    Partial<Pick<UsageLog, "promptTokens" | "candidatesTokens" | "totalTokens" | "error">>
) {
  const log: Omit<UsageLog, "id"> = {
    ...partial,
    ts: Date.now(),
    promptTokens: partial.promptTokens ?? null,
    candidatesTokens: partial.candidatesTokens ?? null,
    totalTokens: partial.totalTokens ?? null,
    error: partial.error ?? null,
  };
  await usageCol(uid).add(log).catch(() => { /* non-fatal */ });
}
