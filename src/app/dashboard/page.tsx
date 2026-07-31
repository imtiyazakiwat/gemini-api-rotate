"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api-client";

interface KeyView {
  id: string;
  label: string;
  keyMask: string;
  liveStatus: "active" | "cooling" | "disabled";
  cooldownRemainingMs: number;
  isCurrent: boolean;
  successCount: number;
  errorCount: number;
}

interface StatusResp {
  currentKeyId: string | null;
  totalKeys: number;
  usableKeys: number;
  coolingKeys: number;
  disabledKeys: number;
  keys: KeyView[];
}

export default function OverviewPage() {
  const [status, setStatus] = useState<StatusResp | null>(null);
  const [analytics, setAnalytics] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  // status is cheap (a few key docs); analytics reads many usage docs, so we
  // poll it far less often to stay friendly to Firestore quota.
  const loadStatus = useCallback(async () => {
    try {
      setStatus(await api.status());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    }
  }, []);

  const loadAnalytics = useCallback(async () => {
    try {
      setAnalytics(await api.analytics(100));
    } catch {
      /* non-fatal: keep last value */
    }
  }, []);

  useEffect(() => {
    loadStatus();
    loadAnalytics();

    let statusTimer: ReturnType<typeof setInterval> | null = null;
    let analyticsTimer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (!statusTimer) statusTimer = setInterval(loadStatus, 15000);
      if (!analyticsTimer) analyticsTimer = setInterval(loadAnalytics, 60000);
    };
    const stop = () => {
      if (statusTimer) { clearInterval(statusTimer); statusTimer = null; }
      if (analyticsTimer) { clearInterval(analyticsTimer); analyticsTimer = null; }
    };

    // Only poll while the tab is visible — avoids burning reads in background.
    const onVisibility = () => {
      if (document.hidden) stop();
      else { loadStatus(); start(); }
    };
    document.addEventListener("visibilitychange", onVisibility);
    start();

    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadStatus, loadAnalytics]);

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-zinc-100">Overview</h1>
        <p className="text-sm text-muted">Live rotation pool and usage at a glance.</p>
      </header>

      {error && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger">
          {error}
        </div>
      )}

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Total keys" value={status?.totalKeys ?? "—"} />
        <Stat label="Usable now" value={status?.usableKeys ?? "—"} tone="ok" />
        <Stat label="Cooling" value={status?.coolingKeys ?? "—"} tone="warn" />
        <Stat label="Requests 24h" value={analytics?.summary?.last24h ?? "—"} />
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Stat label="Total requests" value={analytics?.summary?.total ?? "—"} />
        <Stat label="Success rate" value={analytics ? `${analytics.summary.successRate}%` : "—"} tone="ok" />
        <Stat label="Tokens used" value={fmt(analytics?.summary?.totalTokens)} />
        <Stat label="Avg latency" value={analytics ? `${analytics.summary.avgLatencyMs}ms` : "—"} />
      </div>

      <section className="card">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-medium text-zinc-100">Rotation pool</h2>
          <span className="text-xs text-muted">auto-refreshes every 5s</span>
        </div>

        {!status ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : status.keys.length === 0 ? (
          <p className="text-sm text-muted">
            No Gemini keys yet. Add some on the{" "}
            <a href="/dashboard/keys" className="text-accent">API Keys</a> page.
          </p>
        ) : (
          <ul className="space-y-2">
            {status.keys.map((k) => (
              <li
                key={k.id}
                className="flex items-center justify-between rounded-lg border border-border bg-panel2 px-4 py-3"
              >
                <div className="flex items-center gap-3">
                  <StatusDot status={k.liveStatus} />
                  <div>
                    <div className="flex items-center gap-2 text-sm text-zinc-100">
                      {k.label}
                      {k.isCurrent && (
                        <span className="badge bg-accent/20 text-accent">current</span>
                      )}
                    </div>
                    <div className="font-mono text-xs text-muted">{k.keyMask}</div>
                  </div>
                </div>
                <div className="text-right text-xs text-muted">
                  {k.liveStatus === "cooling" ? (
                    <span className="text-warn">
                      cooling {Math.ceil(k.cooldownRemainingMs / 1000)}s
                    </span>
                  ) : (
                    <span>
                      ✓ {k.successCount} · ✗ {k.errorCount}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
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

function StatusDot({ status }: { status: "active" | "cooling" | "disabled" }) {
  const c =
    status === "active" ? "bg-ok" : status === "cooling" ? "bg-warn animate-pulse" : "bg-muted";
  return <span className={`h-2.5 w-2.5 rounded-full ${c}`} />;
}

function fmt(n?: number | null): string {
  if (n == null) return "—";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
