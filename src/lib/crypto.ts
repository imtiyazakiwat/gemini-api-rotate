import crypto from "crypto";

/**
 * Symmetric encryption for upstream Gemini API keys at rest.
 *
 * Uses AES-256-GCM. The master key comes from ENCRYPTION_KEY (a 32-byte value
 * provided as base64 or hex, or any string which we hash to 32 bytes).
 *
 * Stored format (base64):  iv(12) | authTag(16) | ciphertext
 */

const ALGO = "aes-256-gcm";
const IV_LEN = 12;
const TAG_LEN = 16;

function getMasterKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      "Missing ENCRYPTION_KEY. Set a strong 32-byte secret (base64/hex or any long string)."
    );
  }
  // Accept base64 or hex 32-byte keys directly; otherwise derive via sha256.
  if (/^[A-Fa-f0-9]{64}$/.test(raw)) return Buffer.from(raw, "hex");
  try {
    const b = Buffer.from(raw, "base64");
    if (b.length === 32) return b;
  } catch {
    /* fall through */
  }
  return crypto.createHash("sha256").update(raw).digest();
}

export function encryptSecret(plaintext: string): string {
  const key = getMasterKey();
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

export function decryptSecret(payload: string): string {
  const key = getMasterKey();
  const buf = Buffer.from(payload, "base64");
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const enc = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv(ALGO, key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

/** sha256 hex hash, used for proxy-key tokens (constant info, fast lookup). */
export function sha256(input: string): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

/** Mask a Gemini key for display: keep first 4 + last 4. */
export function maskKey(key: string): string {
  const k = key.trim();
  if (k.length <= 8) return "••••";
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

/** Generate a new proxy token. Raw form shown to the user once. */
export function generateProxyToken(): { raw: string; preview: string; hash: string } {
  const rand = crypto.randomBytes(24).toString("base64url");
  const raw = `grk_live_${rand}`;
  return {
    raw,
    preview: `grk_live_…${rand.slice(-4)}`,
    hash: sha256(raw),
  };
}

/** Validate a user-supplied custom proxy key and return hash + preview. */
export function processCustomKey(
  raw: string
): { ok: true; hash: string; preview: string } | { ok: false; error: string } {
  const key = raw.trim();
  if (key.length < 8) {
    return { ok: false, error: "Custom key must be at least 8 characters." };
  }
  if (!/^[a-zA-Z0-9\-_.\/]+$/.test(key)) {
    return { ok: false, error: "Custom key may only contain letters, numbers, and - _ . /" };
  }
  return { ok: true, hash: sha256(key), preview: maskKey(key) };
}
