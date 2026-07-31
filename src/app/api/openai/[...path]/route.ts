import { NextRequest } from "next/server";
import { handleOpenAIRequest, corsPreflight } from "@/lib/openai-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Alias of the /v1 OpenAI-compatible endpoint, for clients that prefer the
 * app's /api/* convention. A duplicated version prefix is absorbed, so both of
 * these base URLs work:
 *
 *   https://<your-app>/api/openai
 *   https://<your-app>/api/openai/v1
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
