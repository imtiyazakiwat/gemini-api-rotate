import { FieldValue } from "firebase-admin/firestore";
import { decryptSecret } from "./crypto";
import { upstreamCol, rotationRef } from "./store";
import type { UpstreamKey } from "./types";

const COOLDOWN_MS = Number(process.env.KEY_COOLDOWN_MS || 3_600_000);

export interface SelectedKey {
  id: string;
  label: string;
  apiKey: string;
}

function isUsable(k: UpstreamKey, now: number): boolean {
  return k.status !== "disabled" && k.cooldownUntil <= now;
}

/**
 * Select the upstream key to use for the next request.
 *
 * Strategy ("index the current key so we don't check every time"):
 *  1. Read the cached rotation pointer (currentKeyId).
 *  2. If that key is still usable, reuse it directly — no scanning.
 *  3. Otherwise scan the ordered pool for the next usable key (round-robin
 *     starting just after the cached one) and persist the new pointer.
 *
 * Returns null when every key is disabled or cooling.
 */
export async function selectKey(uid: string): Promise<SelectedKey | null> {
  const now = Date.now();

  // Load all keys ordered by their pool position.
  const snap = await upstreamCol(uid).orderBy("order", "asc").get();
  if (snap.empty) return null;

  const keys = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UpstreamKey, "id">) }));

  // 1. Try the cached pointer first.
  const rotDoc = await rotationRef(uid).get();
  const currentId = rotDoc.exists ? (rotDoc.data() as { currentKeyId?: string }).currentKeyId : null;

  if (currentId) {
    const current = keys.find((k) => k.id === currentId);
    if (current && isUsable(current, now) && current.keyEnc) {
      return { id: current.id, label: current.label, apiKey: decryptSecret(current.keyEnc) };
    }
  }

  // 2. Round-robin: find the next usable key after the current pointer.
  const currentIdx = currentId ? keys.findIndex((k) => k.id === currentId) : -1;
  const len = keys.length;

  for (let i = 1; i <= len; i++) {
    const k = keys[(currentIdx + i) % len];
    if (isUsable(k, now) && k.keyEnc) {
      // Persist the new pointer.
      await rotationRef(uid).set({ currentKeyId: k.id, updatedAt: now }, { merge: true });
      return { id: k.id, label: k.label, apiKey: decryptSecret(k.keyEnc) };
    }
  }

  // All keys are cooling or disabled.
  return null;
}

/** Mark a successful use: bump counters, keep it as the current pointer. */
export async function reportSuccess(uid: string, keyId: string): Promise<void> {
  const now = Date.now();
  await Promise.all([
    upstreamCol(uid).doc(keyId).set(
      {
        successCount: FieldValue.increment(1),
        lastUsedAt: now,
        lastError: null,
        status: "active",
      },
      { merge: true }
    ),
    rotationRef(uid).set({ currentKeyId: keyId, updatedAt: now }, { merge: true }),
  ]);
}

/**
 * Mark a failure. Quota / rate-limit style errors (429, RESOURCE_EXHAUSTED)
 * put the key into cooldown and clear it as the current pointer so the next
 * request rotates away from it.
 */
export async function reportFailure(
  uid: string,
  keyId: string,
  status: number,
  message: string
): Promise<void> {
  const now = Date.now();
  const isQuota = status === 429 || /RESOURCE_EXHAUSTED|quota|rate/i.test(message);

  const update: Record<string, unknown> = {
    errorCount: FieldValue.increment(1),
    lastUsedAt: now,
    lastError: message.slice(0, 500),
  };
  if (isQuota) {
    update.status = "cooling";
    update.cooldownUntil = now + COOLDOWN_MS;
  }

  await upstreamCol(uid).doc(keyId).set(update, { merge: true });

  if (isQuota) {
    // Drop the pointer so selectKey() rotates next time.
    const rot = await rotationRef(uid).get();
    if (rot.exists && (rot.data() as { currentKeyId?: string }).currentKeyId === keyId) {
      await rotationRef(uid).set({ currentKeyId: null, updatedAt: now }, { merge: true });
    }
  }
}
