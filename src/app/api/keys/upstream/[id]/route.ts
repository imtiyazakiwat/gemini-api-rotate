import { withUser, json, errorJson } from "@/lib/http";
import { upstreamCol, getDecryptedKey, rotationRef } from "@/lib/store";
import type { UpstreamKey } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// PATCH /api/keys/upstream/[id]  { label?, status?, resetCooldown? }
export const PATCH = withUser(async (req, user, { params }) => {
  const id = params.id;
  const body = (await req.json().catch(() => null)) as
    | { label?: string; status?: UpstreamKey["status"]; resetCooldown?: boolean }
    | null;
  if (!body) return errorJson("Invalid body.", 400);

  const ref = upstreamCol(user.uid).doc(id);
  const snap = await ref.get();
  if (!snap.exists) return errorJson("Key not found.", 404);

  const update: Record<string, unknown> = {};
  if (typeof body.label === "string") update.label = body.label.trim();
  if (body.status && ["active", "cooling", "disabled"].includes(body.status))
    update.status = body.status;
  if (body.resetCooldown) {
    update.cooldownUntil = 0;
    update.status = "active";
  }
  if (Object.keys(update).length === 0) return errorJson("Nothing to update.", 400);

  await ref.set(update, { merge: true });
  return json({ ok: true });
});

// DELETE /api/keys/upstream/[id]
export const DELETE = withUser(async (_req, user, { params }) => {
  const id = params.id;
  const ref = upstreamCol(user.uid).doc(id);
  const snap = await ref.get();
  if (!snap.exists) return errorJson("Key not found.", 404);

  await ref.delete();

  // Clear rotation pointer if it referenced this key.
  const rot = await rotationRef(user.uid).get();
  if (rot.exists && (rot.data() as { currentKeyId?: string }).currentKeyId === id) {
    await rotationRef(user.uid).set({ currentKeyId: null, updatedAt: Date.now() }, { merge: true });
  }
  return json({ ok: true });
});

// GET /api/keys/upstream/[id]?reveal=1 -> reveal full decrypted key (owner only).
export const GET = withUser(async (req, user, { params }) => {
  if (req.nextUrl.searchParams.get("reveal") !== "1")
    return errorJson("Pass ?reveal=1 to reveal.", 400);
  const key = await getDecryptedKey(user.uid, params.id);
  if (!key) return errorJson("Key not found.", 404);
  return json({ key });
});
