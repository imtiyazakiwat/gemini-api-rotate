import { withUser, json } from "@/lib/http";
import { selectKey } from "@/lib/rotation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const GEMINI_BASE = "https://generativelanguage.googleapis.com";

/** Curated fallback if no upstream key is available to list live models. */
const FALLBACK_MODELS = [
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-2.0-flash-lite",
  "gemini-1.5-pro",
  "gemini-1.5-flash",
  "gemini-1.5-flash-8b",
];

// GET /api/models -> list models usable for generateContent.
export const GET = withUser(async (_req, user) => {
  const selected = await selectKey(user.uid);
  if (!selected) {
    return json({ models: FALLBACK_MODELS, source: "fallback" });
  }

  try {
    const url = `${GEMINI_BASE}/v1beta/models?key=${encodeURIComponent(selected.apiKey)}&pageSize=200`;
    const res = await fetch(url);
    if (!res.ok) return json({ models: FALLBACK_MODELS, source: "fallback" });

    const data = (await res.json()) as {
      models?: { name: string; supportedGenerationMethods?: string[] }[];
    };
    const models = (data.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, ""))
      .sort();

    return json({ models: models.length ? models : FALLBACK_MODELS, source: models.length ? "live" : "fallback" });
  } catch {
    return json({ models: FALLBACK_MODELS, source: "fallback" });
  }
});
