import { FieldValue } from "firebase-admin/firestore";
import { proxyCol, usageCol } from "./store";
import type { UsageLog } from "./types";

/**
 * Analytics write helpers shared by the Gemini-native and OpenAI-compatible
 * forwarders so both surfaces produce identically-shaped UsageLog records.
 */

/** Token fields are optional at the call site; they default to null. */
export type UsagePartial = Omit<
  UsageLog,
  "id" | "ts" | "promptTokens" | "candidatesTokens" | "totalTokens" | "error"
> &
  Partial<Pick<UsageLog, "promptTokens" | "candidatesTokens" | "totalTokens" | "error">>;

/** Append a usage record. Never throws — analytics must not break a proxied call. */
export async function writeUsage(uid: string, partial: UsagePartial): Promise<void> {
  const log: Omit<UsageLog, "id"> = {
    ...partial,
    api: partial.api ?? "gemini",
    ts: Date.now(),
    promptTokens: partial.promptTokens ?? null,
    candidatesTokens: partial.candidatesTokens ?? null,
    totalTokens: partial.totalTokens ?? null,
    error: partial.error ?? null,
  };
  await usageCol(uid)
    .add(log)
    .catch(() => {
      /* non-fatal */
    });
}

/** Bump the caller-facing proxy token's counters. */
export async function bumpProxyKey(uid: string, proxyKeyId: string): Promise<void> {
  await proxyCol(uid)
    .doc(proxyKeyId)
    .set({ requestCount: FieldValue.increment(1), lastUsedAt: Date.now() }, { merge: true })
    .catch(() => {
      /* non-fatal */
    });
}
