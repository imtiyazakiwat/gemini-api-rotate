import { NextRequest } from "next/server";
import { getUserFromRequest, unauthorized, type AuthedUser } from "./auth";

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function errorJson(message: string, status = 400): Response {
  return json({ error: { message, code: status } }, status);
}

/**
 * Wrap a route handler so it only runs for an authenticated dashboard user.
 * Returns 401 otherwise.
 */
export function withUser(
  handler: (req: NextRequest, user: AuthedUser, ctx: { params: Record<string, string> }) => Promise<Response>
) {
  return async (req: NextRequest, ctx: { params: Record<string, string> }) => {
    const user = await getUserFromRequest(req);
    if (!user) return unauthorized();
    try {
      return await handler(req, user, ctx);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Internal error";
      return errorJson(msg, 500);
    }
  };
}
