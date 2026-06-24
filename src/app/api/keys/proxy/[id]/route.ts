import { withUser, json, errorJson } from "@/lib/http";
import { adminDb } from "@/lib/firebase-admin";
import { proxyCol } from "@/lib/store";
import type { ProxyKey } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PATCH /api/keys/proxy/[id]  { label?, enabled? }
export const PATCH = withUser(async (req, user, { params }) => {
  const body = (await req.json().catch(() => null)) as
    | { label?: string; enabled?: boolean }
    | null;
  if (!body) return errorJson("Invalid body.", 400);

  const ref = proxyCol(user.uid).doc(params.id);
  const snap = await ref.get();
  if (!snap.exists) return errorJson("Token not found.", 404);

  const update: Record<string, unknown> = {};
  if (typeof body.label === "string") update.label = body.label.trim();
  if (typeof body.enabled === "boolean") update.enabled = body.enabled;
  if (Object.keys(update).length === 0) return errorJson("Nothing to update.", 400);

  await ref.set(update, { merge: true });
  return json({ ok: true });
});

// DELETE /api/keys/proxy/[id]
export const DELETE = withUser(async (_req, user, { params }) => {
  const ref = proxyCol(user.uid).doc(params.id);
  const snap = await ref.get();
  if (!snap.exists) return errorJson("Token not found.", 404);

  const { tokenHash } = snap.data() as ProxyKey;
  await ref.delete();
  // Remove the global lookup index entry too.
  if (tokenHash) await adminDb.collection("proxyKeyIndex").doc(tokenHash).delete();

  return json({ ok: true });
});
