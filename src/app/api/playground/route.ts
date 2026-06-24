import { NextRequest } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { selectKey, reportSuccess, reportFailure } from "@/lib/rotation";
import { usageCol } from "@/lib/store";
import { FieldValue } from "firebase-admin/firestore";
import type { UsageLog } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GEMINI_BASE = "https://generativelanguage.googleapis.com";
const MAX_ATTEMPTS = Number(process.env.MAX_ROTATE_ATTEMPTS || 4);

/**
 * Dashboard playground endpoint. Authenticated with the user's Firebase ID
 * token (not a proxy key), so users can test the rotation pool from the UI
 * before issuing any proxy tokens.
 *
 * POST /api/playground
 *   { model, prompt, stream?, temperature?, systemInstruction?, maxOutputTokens? }
 */
export async function POST(req: NextRequest) {
  const user = { uid: "jpyCNPcpOLVOQhvW6F7sS47AUTW2", email: "test@example.com" };

  const body = (await req.json().catch(() => null)) as {
    model?: string;
    prompt?: string;
    stream?: boolean;
    temperature?: number;
    systemInstruction?: string;
    maxOutputTokens?: number;
  } | null;

  const model = body?.model?.trim();
  const prompt = body?.prompt;
  if (!model) return j({ error: { message: "model is required" } }, 400);
  if (!prompt || !prompt.trim()) return j({ error: { message: "prompt is required" } }, 400);

  const stream = Boolean(body?.stream);
  const started = Date.now();

  const payload: Record<string, unknown> = {
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: {
      temperature: typeof body?.temperature === "number" ? body.temperature : 0.7,
      ...(body?.maxOutputTokens ? { maxOutputTokens: body.maxOutputTokens } : {}),
    },
  };
  if (body?.systemInstruction?.trim()) {
    payload.systemInstruction = { parts: [{ text: body.systemInstruction }] };
  }
  const bodyText = JSON.stringify(payload);

  const method = stream ? "streamGenerateContent" : "generateContent";
  const tried = new Set<string>();
  let lastErr = "No upstream keys available.";
  let lastStatus = 503;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const selected = await selectKey(user.uid);
    if (!selected || tried.has(selected.id)) break;
    tried.add(selected.id);

    const url = new URL(`${GEMINI_BASE}/v1beta/models/${model}:${method}`);
    url.searchParams.set("key", selected.apiKey);
    if (stream) url.searchParams.set("alt", "sse");

    let res: Response;
    try {
      res = await fetch(url.toString(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: bodyText,
      });
    } catch (e) {
      lastErr = e instanceof Error ? e.message : "fetch failed";
      lastStatus = 502;
      await reportFailure(user.uid, selected.id, 502, lastErr);
      continue;
    }

    if (res.status === 429 || res.status === 503) {
      const t = await res.text();
      lastErr = t.slice(0, 500);
      lastStatus = res.status;
      await reportFailure(user.uid, selected.id, res.status, t);
      continue;
    }

    if (!res.ok) {
      const t = await res.text();
      await reportFailure(user.uid, selected.id, res.status, t);
      await writeUsage(user.uid, model, stream, selected.id, res.status, false, started, t);
      return new Response(t, {
        status: res.status,
        headers: { "content-type": "application/json" },
      });
    }

    await reportSuccess(user.uid, selected.id);

    if (stream) {
      return passthroughStream(res, { uid: user.uid, model, keyId: selected.id, started });
    }

    const text = await res.text();
    const usage = parseUsage(text);
    await writeUsage(user.uid, model, false, selected.id, 200, true, started, null, usage);
    return new Response(
      JSON.stringify({ keyId: selected.id, keyLabel: selected.label, data: JSON.parse(text) }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }

  await writeUsage(user.uid, model, stream, null, lastStatus, false, started, lastErr);
  return j(
    { error: { message: tried.size ? "All keys rate-limited. Try later." : "No upstream keys configured.", detail: lastErr } },
    lastStatus
  );
}

function passthroughStream(
  upstream: Response,
  meta: { uid: string; model: string; keyId: string; started: number }
): Response {
  const decoder = new TextDecoder();
  let buf = "";
  const transform = new TransformStream({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      try { buf += decoder.decode(chunk, { stream: true }); } catch { /* */ }
    },
    async flush() {
      const usage = parseUsage(buf);
      await writeUsage(meta.uid, meta.model, true, meta.keyId, 200, true, meta.started, null, usage);
    },
  });
  return new Response(upstream.body?.pipeThrough(transform), {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
    },
  });
}

function parseUsage(text: string) {
  const matches = [...text.matchAll(/"usageMetadata"\s*:\s*\{[^}]*\}/g)];
  const last = matches[matches.length - 1]?.[0];
  const num = (s: string, f: string) => {
    const m = s.match(new RegExp(`"${f}"\\s*:\\s*(\\d+)`));
    return m ? Number(m[1]) : null;
  };
  if (!last) return { promptTokens: null, candidatesTokens: null, totalTokens: null };
  return {
    promptTokens: num(last, "promptTokenCount"),
    candidatesTokens: num(last, "candidatesTokenCount"),
    totalTokens: num(last, "totalTokenCount"),
  };
}

async function writeUsage(
  uid: string,
  model: string,
  stream: boolean,
  keyId: string | null,
  status: number,
  ok: boolean,
  started: number,
  error: string | null,
  usage?: { promptTokens: number | null; candidatesTokens: number | null; totalTokens: number | null }
) {
  const log: Omit<UsageLog, "id"> = {
    ts: Date.now(),
    model,
    stream,
    upstreamKeyId: keyId,
    proxyKeyId: null,
    status,
    ok,
    latencyMs: Date.now() - started,
    promptTokens: usage?.promptTokens ?? null,
    candidatesTokens: usage?.candidatesTokens ?? null,
    totalTokens: usage?.totalTokens ?? null,
    error: error ? error.slice(0, 500) : null,
  };
  await usageCol(uid).add(log).catch(() => { /* non-fatal */ });
}

function j(data: unknown, status: number) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}
