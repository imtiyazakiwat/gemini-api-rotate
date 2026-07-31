import { NextRequest } from "next/server";
import { handleOpenAIRequest, corsPreflight } from "@/lib/openai-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * OpenAI-compatible endpoint.
 *
 * Point any OpenAI client at this base URL and use a proxy token as the API key:
 *
 *   base_url = https://<your-app>/v1
 *   api_key  = grk_live_...
 *
 * Every path Google's OpenAI compatibility layer supports is forwarded:
 *   POST /v1/chat/completions          (incl. stream, tools, vision, audio)
 *   POST /v1/embeddings
 *   GET  /v1/models  ·  GET /v1/models/{id}
 *   POST /v1/images/generations
 *   POST /v1/videos  ·  GET /v1/videos/{id}
 *   POST /v1/batches ·  GET /v1/batches/{id}
 */
async function handle(req: NextRequest, ctx: { params: { path?: string[] } }) {
  return handleOpenAIRequest(req, ctx.params.path ?? []);
}

export function OPTIONS(req: NextRequest) {
  return corsPreflight(req);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
