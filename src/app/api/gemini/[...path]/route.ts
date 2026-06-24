import { NextRequest } from "next/server";
import { forwardToGemini } from "@/lib/proxy-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Gemini-compatible proxy endpoint.
 *
 * Base URL for clients:  https://<your-app>/api/gemini
 * Then use the exact Google paths, e.g.:
 *   POST /api/gemini/v1beta/models/gemini-2.0-flash:generateContent
 *   POST /api/gemini/v1beta/models/gemini-2.0-flash:streamGenerateContent?alt=sse
 *   GET  /api/gemini/v1beta/models
 *
 * Auth: send your proxy token via Authorization: Bearer, x-goog-api-key, or ?key=.
 */

const KNOWN_VERSIONS = new Set(["v1", "v1beta", "v1alpha"]);

function splitPath(segments: string[]): { apiVersion: string; geminiPath: string } {
  if (segments.length && KNOWN_VERSIONS.has(segments[0])) {
    return { apiVersion: segments[0], geminiPath: segments.slice(1).join("/") };
  }
  // Default to v1beta if the client omitted the version.
  return { apiVersion: "v1beta", geminiPath: segments.join("/") };
}

function isStream(geminiPath: string, req: NextRequest): boolean {
  if (/:streamGenerateContent/i.test(geminiPath)) return true;
  const alt = req.nextUrl.searchParams.get("alt");
  return alt === "sse";
}

async function handle(req: NextRequest, ctx: { params: { path?: string[] } }) {
  const segments = ctx.params.path || [];
  if (segments.length === 0) {
    return new Response(
      JSON.stringify({ error: { message: "No Gemini path provided.", code: 400 } }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
  const { apiVersion, geminiPath } = splitPath(segments);
  return forwardToGemini(req, {
    apiVersion,
    geminiPath,
    stream: isStream(geminiPath, req),
  });
}

export const GET = handle;
export const POST = handle;
