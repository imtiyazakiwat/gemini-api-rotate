import { withUser, json, errorJson } from "@/lib/http";
import { encryptSecret, maskKey } from "@/lib/crypto";
import { upstreamCol, listUpstreamKeys, toPublicUpstream } from "@/lib/store";
import type { UpstreamKey } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/keys/upstream  -> list this user's Gemini keys (no secrets).
export const GET = withUser(async (_req, user) => {
  const keys = await listUpstreamKeys(user.uid);
  return json({ keys: keys.map(toPublicUpstream) });
});

// POST /api/keys/upstream  { label?, key }  -> add a Gemini key to the pool.
export const POST = withUser(async (req, user) => {
  const body = (await req.json().catch(() => null)) as
    | { label?: string; key?: string }
    | null;
  const rawKey = body?.key?.trim();
  if (!rawKey) return errorJson("Field 'key' is required.", 400);
  if (rawKey.length < 10) return errorJson("That doesn't look like a valid API key.", 400);

  // Determine order = current count (append to end).
  const existing = await upstreamCol(user.uid).count().get();
  const order = existing.data().count;

  const now = Date.now();
  const doc: Omit<UpstreamKey, "id"> = {
    label: body?.label?.trim() || `Key ${order + 1}`,
    keyEnc: encryptSecret(rawKey),
    keyMask: maskKey(rawKey),
    status: "active",
    cooldownUntil: 0,
    order,
    successCount: 0,
    errorCount: 0,
    lastUsedAt: null,
    lastError: null,
    createdAt: now,
  };

  const ref = await upstreamCol(user.uid).add(doc);
  const { keyEnc, ...pub } = { id: ref.id, ...doc };
  return json({ key: pub }, 201);
});
