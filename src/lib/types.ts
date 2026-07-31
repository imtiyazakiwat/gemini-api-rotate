// Shared types for the Gemini API key rotator.

export type UpstreamKeyStatus = "active" | "cooling" | "disabled";

/** A real Gemini API key in the rotation pool (stored encrypted). */
export interface UpstreamKey {
  id: string;
  label: string;
  /** AES-256-GCM encrypted key payload. Never sent to client. */
  keyEnc?: string;
  /** Masked preview, e.g. "AIza…7Xb2". Safe to show. */
  keyMask: string;
  status: UpstreamKeyStatus;
  /** Epoch ms until which the key is cooling down after a quota error. */
  cooldownUntil: number;
  order: number;
  successCount: number;
  errorCount: number;
  lastUsedAt: number | null;
  lastError: string | null;
  createdAt: number;
}

/** Public-safe view of an upstream key (no secret material). */
export type UpstreamKeyPublic = Omit<UpstreamKey, "keyEnc">;

/** A token a user generates to call THIS proxy (Gemini-compatible). */
export interface ProxyKey {
  id: string;
  label: string;
  /** sha256 hash of the token. The raw token is shown only once at creation. */
  tokenHash: string;
  /** Display preview, e.g. "grk_live_…9f2a". */
  tokenPreview: string;
  enabled: boolean;
  /** True when the user supplied their own key instead of auto-generating. */
  isCustom?: boolean;
  requestCount: number;
  lastUsedAt: number | null;
  createdAt: number;
}

export type ProxyKeyPublic = Omit<ProxyKey, "tokenHash">;

/** Cached rotation pointer so we don't rescan every request. */
export interface RotationMeta {
  currentKeyId: string | null;
  updatedAt: number;
}

/** Which compatibility surface served a request. */
export type ApiSurface = "gemini" | "openai";

/** A single proxied request record for analytics. */
export interface UsageLog {
  id: string;
  ts: number;
  model: string;
  stream: boolean;
  /** Which endpoint family handled it. Absent on records written before this existed. */
  api?: ApiSurface;
  upstreamKeyId: string | null;
  proxyKeyId: string | null;
  status: number;
  ok: boolean;
  latencyMs: number;
  promptTokens: number | null;
  candidatesTokens: number | null;
  totalTokens: number | null;
  error: string | null;
}
