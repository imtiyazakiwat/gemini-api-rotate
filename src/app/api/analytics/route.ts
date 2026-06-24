import { withUser, json } from "@/lib/http";
import { recentUsage } from "@/lib/store";
import type { UsageLog } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/analytics?limit=200 -> aggregate stats + recent request logs.
export const GET = withUser(async (req, user) => {
  const limit = Math.min(Number(req.nextUrl.searchParams.get("limit") || 200), 500);
  const logs = await recentUsage(user.uid, limit);

  const now = Date.now();
  const dayAgo = now - 86_400_000;

  let total = 0, ok = 0, failed = 0, tokens = 0, last24 = 0, latencySum = 0, latencyN = 0;
  const byModel: Record<string, { count: number; tokens: number }> = {};
  const byDay: Record<string, number> = {};

  for (const l of logs) {
    total++;
    if (l.ok) ok++; else failed++;
    if (l.totalTokens) tokens += l.totalTokens;
    if (l.ts >= dayAgo) last24++;
    if (l.latencyMs) { latencySum += l.latencyMs; latencyN++; }

    const m = l.model || "unknown";
    byModel[m] = byModel[m] || { count: 0, tokens: 0 };
    byModel[m].count++;
    byModel[m].tokens += l.totalTokens || 0;

    const day = new Date(l.ts).toISOString().slice(0, 10);
    byDay[day] = (byDay[day] || 0) + 1;
  }

  return json({
    summary: {
      total,
      ok,
      failed,
      successRate: total ? Math.round((ok / total) * 1000) / 10 : 0,
      totalTokens: tokens,
      last24h: last24,
      avgLatencyMs: latencyN ? Math.round(latencySum / latencyN) : 0,
    },
    byModel,
    byDay,
    logs: logs.slice(0, 50) as UsageLog[],
  });
});
