import { NextRequest } from "next/server";
import { adminAuth } from "./firebase-admin";
import { adminDb } from "./firebase-admin";
import { sha256 } from "./crypto";
import type { ProxyKey } from "./types";

export interface AuthedUser {
  uid: string;
  email: string | null;
}

/**
 * Verify a Firebase ID token from the Authorization header for dashboard /
 * management endpoints. Returns null when missing or invalid.
 */
export async function getUserFromRequest(
  req: NextRequest
): Promise<AuthedUser | null> {
  const header = req.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(match[1]);
    return { uid: decoded.uid, email: decoded.email ?? null };
  } catch {
    return null;
  }
}

/** Helper: 401 JSON response. */
export function unauthorized(message = "Unauthorized") {
  return new Response(JSON.stringify({ error: { message, code: 401 } }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Resolve a proxy token (used by the Gemini-compatible endpoints) to its owner.
 *
 * Accepts the token from any of the conventions clients use:
 *  - Authorization: Bearer <token>
 *  - x-goog-api-key: <token>           (Gemini SDK style)
 *  - ?key=<token>                       (query param, Gemini REST style)
 *
 * Returns the owning uid + the matched proxy key doc, or null.
 */
export async function resolveProxyKey(
  req: NextRequest
): Promise<{ uid: string; proxyKey: ProxyKey } | null> {
  const token = extractProxyToken(req);
  if (!token) return null;

  const hash = sha256(token);
  // proxyKeys are stored per user under users/{uid}/proxyKeys/{id}; we keep a
  // top-level index for O(1) lookup by hash.
  const snap = await adminDb
    .collection("proxyKeyIndex")
    .doc(hash)
    .get();
  if (!snap.exists) return null;
  const { uid, keyId } = snap.data() as { uid: string; keyId: string };
  if (!uid || !keyId) return null;

  const keyDoc = await adminDb
    .collection("users")
    .doc(uid)
    .collection("proxyKeys")
    .doc(keyId)
    .get();
  if (!keyDoc.exists) return null;

  const proxyKey = { id: keyDoc.id, ...(keyDoc.data() as Omit<ProxyKey, "id">) };
  if (!proxyKey.enabled) return null;

  return { uid, proxyKey };
}

export function extractProxyToken(req: NextRequest): string | null {
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.match(/^Bearer\s+(.+)$/i);
  if (bearer) return bearer[1].trim();

  const googKey = req.headers.get("x-goog-api-key");
  if (googKey) return googKey.trim();

  const qp = req.nextUrl.searchParams.get("key");
  if (qp) return qp.trim();

  return null;
}
