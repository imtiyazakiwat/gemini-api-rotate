"use client";

import { clientAuth } from "@/lib/firebase-client";

/**
 * Authenticated fetch helper for dashboard endpoints. Attaches the current
 * user's Firebase ID token as a Bearer credential.
 */
async function authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const user = clientAuth.currentUser;
  const token = user ? await user.getIdToken() : null;
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  if (token) headers.set("authorization", `Bearer ${token}`);
  return fetch(path, { ...init, headers });
}

async function asJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const msg = (data as any)?.error?.message || `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export const api = {
  // ---- Upstream (Gemini) keys ----
  listUpstream: () => authedFetch("/api/keys/upstream").then((r) => asJson<{ keys: any[] }>(r)),
  addUpstream: (label: string, key: string) =>
    authedFetch("/api/keys/upstream", { method: "POST", body: JSON.stringify({ label, key }) }).then((r) => asJson<{ key: any }>(r)),
  patchUpstream: (id: string, patch: Record<string, unknown>) =>
    authedFetch(`/api/keys/upstream/${id}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => asJson(r)),
  deleteUpstream: (id: string) =>
    authedFetch(`/api/keys/upstream/${id}`, { method: "DELETE" }).then((r) => asJson(r)),
  revealUpstream: (id: string) =>
    authedFetch(`/api/keys/upstream/${id}?reveal=1`).then((r) => asJson<{ key: string }>(r)),

  // ---- Proxy tokens ----
  listProxy: () => authedFetch("/api/keys/proxy").then((r) => asJson<{ keys: any[] }>(r)),
  addProxy: (label: string, customKey?: string) =>
    authedFetch("/api/keys/proxy", {
      method: "POST",
      body: JSON.stringify({ label, ...(customKey && { customKey }) }),
    }).then((r) => asJson<{ key: any; token: string }>(r)),
  patchProxy: (id: string, patch: Record<string, unknown>) =>
    authedFetch(`/api/keys/proxy/${id}`, { method: "PATCH", body: JSON.stringify(patch) }).then((r) => asJson(r)),
  deleteProxy: (id: string) =>
    authedFetch(`/api/keys/proxy/${id}`, { method: "DELETE" }).then((r) => asJson(r)),

  // ---- Status / analytics / models ----
  status: () => authedFetch("/api/status").then((r) => asJson<any>(r)),
  analytics: (limit = 200) => authedFetch(`/api/analytics?limit=${limit}`).then((r) => asJson<any>(r)),
  models: () => authedFetch("/api/models").then((r) => asJson<{ models: string[]; source: string }>(r)),

  // ---- Playground (raw fetch so caller can stream) ----
  playground: async (body: Record<string, unknown>): Promise<Response> =>
    authedFetch("/api/playground", { method: "POST", body: JSON.stringify(body) }),
};
