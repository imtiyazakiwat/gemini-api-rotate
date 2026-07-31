"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api-client";

interface Log {
  id: string;
  ts: number;
  model: string;
  stream: boolean;
  status: number;
  ok: boolean;
  latencyMs: number;
  totalTokens: number | null;
  error: string | null;
}

interface Analytics {
  summary: {
    total: number;
    ok: number;
    failed: number;
    successRate: number;
    totalTokens: number;
    last24h: number;
    avgLatencyMs: number;
  };
  byModel: Record<string, { count: number; tokens: number }>;
  byDay: Record<string, number>;
  logs: Log[];
}

export default function AnalyticsPage() {
  const [data, setData] = useState<Analytics | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.analytics(150));
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load analytics");
    }
  }, []);

  useEffect(() => {
    load();
    // Analytics reads many usage docs; refresh sparingly and only while the
    // tab is visible to stay within Firestore quota.
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => { if (!timer) timer = setInterval(load, 60000); };
    const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
    const onVisibility = () => {
      if (document.hidden) stop();
      else { load(); start(); }
    };
    document.addEventListener("visibilitychange", onVisibility);
    start();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load]);

  const models = data ? Object.entries(data.byModel).sort((a, b) => b[1].count - a[1].count) : [];
  const days = data ? Object.entries(data.byDay).sort((a, b) => a[0].localeCompare(b[0])) : [];
  const maxDay = days.reduce((m, [, n]) => Math.max(m, n), 0) || 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-zinc-100">Analytics</h1>
        <p className="text-sm text-muted">Usage across your rotation pool.</p>
      </header>

      {err && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
          {err}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Total requests" value={data?.summary.total ?? "—"} />
        <Stat label="Success rate" value={data ? `${data.summary.successRate}%` : "—"} tone="ok" />
        <Stat label="Failed" value={data?.summary.failed ?? "—"} tone="warn" />
        <Stat label="Avg latency" value={data ? `${data.summary.avgLatencyMs}ms` : "—"} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card">
          <h2 className="mb-4 font-medium text-zinc-100">Requests by day</h2>
          {days.length === 0 ? (
            <p className="text-sm text-muted">No data yet.</p>
          ) : (
            <div className="flex h-40 items-end gap-2">
              {days.map(([day, n]) => (
                <div key={day} className="flex flex-1 flex-col items-center gap-1">
                  <div
                    className="w-full rounded-t bg-accent/70"
                    style={{ height: `${(n / maxDay) * 100}%`, minHeight: 2 }}
                    title={`${day}: ${n}`}
                  />
                  <span className="text-[10px] text-muted">{day.slice(5)}</span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="card">
          <h2 className="mb-4 font-medium text-zinc-100">By model</h2>
          {models.length === 0 ? (
            <p className="text-sm text-muted">No data yet.</p>
          ) : (
            <ul className="space-y-2">
              {models.map(([model, m]) => (
                <li key={model} className="flex items-center justify-between text-sm">
                  <span className="font-mono text-zinc-200">{model}</span>
                  <span className="text-muted">
                    {m.count} reqs · {fmt(m.tokens)} tok
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card">
        <h2 className="mb-4 font-medium text-zinc-100">Recent requests</h2>
        {!data || data.logs.length === 0 ? (
          <p className="text-sm text-muted">No requests logged yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs uppercase tracking-wide text-muted">
                  <th className="pb-2 pr-4 font-medium">Time</th>
                  <th className="pb-2 pr-4 font-medium">Model</th>
                  <th className="pb-2 pr-4 font-medium">Type</th>
                  <th className="pb-2 pr-4 font-medium">Status</th>
                  <th className="pb-2 pr-4 font-medium">Latency</th>
                  <th className="pb-2 font-medium">Tokens</th>
                </tr>
              </thead>
              <tbody>
                {data.logs.map((l) => (
                  <tr key={l.id} className="border-t border-border">
                    <td className="py-2 pr-4 text-muted">{new Date(l.ts).toLocaleTimeString()}</td>
                    <td className="py-2 pr-4 font-mono text-xs text-zinc-200">{l.model}</td>
                    <td className="py-2 pr-4 text-muted">{l.stream ? "stream" : "single"}</td>
                    <td className="py-2 pr-4">
                      <span className={l.ok ? "text-ok" : "text-danger"}>{l.status}</span>
                    </td>
                    <td className="py-2 pr-4 text-muted">{l.latencyMs}ms</td>
                    <td className="py-2 text-muted">{l.totalTokens ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: "ok" | "warn" }) {
  const color = tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : "text-zinc-100";
  return (
    <div className="card">
      <div className="text-xs uppercase tracking-wide text-muted">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${color}`}>{value}</div>
    </div>
  );
}

function fmt(n?: number | null): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
