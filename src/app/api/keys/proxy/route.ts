import { withUser, json, errorJson } from "@/lib/http";
import { adminDb } from "@/lib/firebase-admin";
import { generateProxyToken } from "@/lib/crypto";
import { proxyCol, listProxyKeys } from "@/lib/store";
import type { ProxyKey, ProxyKeyPublic } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function toPublic(k: ProxyKey): ProxyKeyPublic {
  const { tokenHash, ...rest } = k;
  return rest;
}

// GET /api/keys/proxy -> list proxy tokens (previews only).
export const GET = withUser(async (_req, user) => {
  const keys = await listProxyKeys(user.uid);
  return json({ keys: keys.map(toPublic) });
});

// POST /api/keys/proxy { label? } -> mint a new proxy token (raw shown once).
export const POST = withUser(async (req, user) => {
  const body = (await req.json().catch(() => null)) as { label?: string } | null;
  const { raw, preview, hash } = generateProxyToken();
  const now = Date.now();

  const doc: Omit<ProxyKey, "id"> = {
    label: body?.label?.trim() || "Default token",
    tokenHash: hash,
    tokenPreview: preview,
    enabled: true,
    requestCount: 0,
    lastUsedAt: null,
    createdAt: now,
  };

  const ref = await proxyCol(user.uid).add(doc);

  // Global index for O(1) lookup at proxy time.
  await adminDb.collection("proxyKeyIndex").doc(hash).set({
    uid: user.uid,
    keyId: ref.id,
  });

  // Raw token returned exactly once.
  return json({ key: toPublic({ id: ref.id, ...doc }), token: raw }, 201);
});
