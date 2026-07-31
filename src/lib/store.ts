import { adminDb } from "./firebase-admin";
import { decryptSecret } from "./crypto";
import type {
  ProxyKey,
  RotationMeta,
  UpstreamKey,
  UpstreamKeyPublic,
  UsageLog,
} from "./types";

/**
 * Firestore data-access layer.
 *
 * IMPORTANT: this Firebase project is shared with other apps (a gym-management
 * app already owns top-level `users`, `payments`, etc.). To avoid any
 * collision, ALL data for this app lives under a single namespace document:
 *
 *   apps/geminiRotator/users/{uid}/upstreamKeys/{id}  -> UpstreamKey (encrypted)
 *   apps/geminiRotator/users/{uid}/proxyKeys/{id}     -> ProxyKey
 *   apps/geminiRotator/users/{uid}/meta/rotation      -> RotationMeta (current key)
 *   apps/geminiRotator/users/{uid}/usage/{id}         -> UsageLog (analytics)
 *   apps/geminiRotator/proxyKeyIndex/{tokenHash}      -> { uid, keyId } (O(1) lookup)
 */

const APP_NS = "geminiRotator";

/** Namespace root: apps/geminiRotator */
export const appRoot = adminDb.collection("apps").doc(APP_NS);

const userRef = (uid: string) => appRoot.collection("users").doc(uid);

/** Global proxy-token hash index (scoped to this app). */
export const proxyIndexCol = () => appRoot.collection("proxyKeyIndex");

export const upstreamCol = (uid: string) => userRef(uid).collection("upstreamKeys");
export const proxyCol = (uid: string) => userRef(uid).collection("proxyKeys");
export const usageCol = (uid: string) => userRef(uid).collection("usage");
export const rotationRef = (uid: string) => userRef(uid).collection("meta").doc("rotation");

// ----------------------------- Upstream keys ------------------------------

export async function listUpstreamKeys(uid: string): Promise<UpstreamKey[]> {
  const snap = await upstreamCol(uid).orderBy("order", "asc").get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UpstreamKey, "id">) }));
}

/** Strip secret material for client responses. */
export function toPublicUpstream(k: UpstreamKey): UpstreamKeyPublic {
  const { keyEnc, ...rest } = k;
  return rest;
}

export async function getDecryptedKey(uid: string, id: string): Promise<string | null> {
  const doc = await upstreamCol(uid).doc(id).get();
  if (!doc.exists) return null;
  const data = doc.data() as UpstreamKey;
  if (!data.keyEnc) return null;
  return decryptSecret(data.keyEnc);
}

// ------------------------------- Rotation ---------------------------------

export async function getRotationMeta(uid: string): Promise<RotationMeta> {
  const doc = await rotationRef(uid).get();
  if (!doc.exists) return { currentKeyId: null, updatedAt: 0 };
  return doc.data() as RotationMeta;
}

export async function setRotationMeta(uid: string, currentKeyId: string | null) {
  await rotationRef(uid).set(
    { currentKeyId, updatedAt: Date.now() } satisfies RotationMeta,
    { merge: true }
  );
}

// -------------------------------- Usage -----------------------------------

export async function logUsage(uid: string, log: Omit<UsageLog, "id">) {
  // Fire-and-forget friendly; caller may await or not.
  await usageCol(uid).add(log);
}

export async function recentUsage(uid: string, limit = 100): Promise<UsageLog[]> {
  const snap = await usageCol(uid).orderBy("ts", "desc").limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UsageLog, "id">) }));
}

// ------------------------------ Proxy keys --------------------------------

export async function listProxyKeys(uid: string): Promise<ProxyKey[]> {
  const snap = await proxyCol(uid).orderBy("createdAt", "desc").get();
  return snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ProxyKey, "id">) }));
}
