import { withUser, json, errorJson } from "@/lib/http";
import { generateProxyToken, processCustomKey } from "@/lib/crypto";
import { proxyCol, listProxyKeys, proxyIndexCol } from "@/lib/store";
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

// POST /api/keys/proxy { label?, customKey? } -> mint a new proxy token (raw shown once).
export const POST = withUser(async (req, user) => {
  const body = (await req.json().catch(() => null)) as {
    label?: string;
    customKey?: string;
  } | null;

  let raw: string;
  let preview: string;
  let hash: string;
  let isCustom = false;

  if (body?.customKey) {
    const result = processCustomKey(body.customKey);
    if (!result.ok) return errorJson(result.error, 400);
    // Check uniqueness — also clean up orphaned index entries (doc deleted but index left behind).
    const existing = await proxyIndexCol().doc(result.hash).get();
    if (existing.exists) {
      const { uid: idxUid, keyId: idxKeyId } = existing.data() as { uid: string; keyId: string };
      const keyDoc = await proxyCol(idxUid).doc(idxKeyId).get();
      if (keyDoc.exists) {
        return errorJson("This key is already in use. Please choose a different one.", 409);
      }
      // Orphaned entry — clean it up so we can reuse the hash.
      await existing.ref.delete();
    }
    raw = body.customKey.trim();
    preview = result.preview;
    hash = result.hash;
    isCustom = true;
  } else {
    const generated = generateProxyToken();
    raw = generated.raw;
    preview = generated.preview;
    hash = generated.hash;
  }

  const now = Date.now();

  const doc: Omit<ProxyKey, "id"> = {
    label: body?.label?.trim() || "Default token",
    tokenHash: hash,
    tokenPreview: preview,
    enabled: true,
    ...(isCustom && { isCustom: true }),
    requestCount: 0,
    lastUsedAt: null,
    createdAt: now,
  };

  const ref = await proxyCol(user.uid).add(doc);

  // Global index for O(1) lookup at proxy time (namespaced to this app).
  await proxyIndexCol().doc(hash).set({
    uid: user.uid,
    keyId: ref.id,
  });

  // Raw token returned exactly once.
  return json({ key: toPublic({ id: ref.id, ...doc }), token: raw }, 201);
});
