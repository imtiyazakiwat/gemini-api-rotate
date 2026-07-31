"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api-client";

interface UpstreamKey {
  id: string;
  label: string;
  keyMask: string;
  status: "active" | "cooling" | "disabled";
  cooldownUntil: number;
  successCount: number;
  errorCount: number;
  lastError: string | null;
}

interface ProxyKey {
  id: string;
  label: string;
  tokenPreview: string;
  enabled: boolean;
  isCustom?: boolean;
  requestCount: number;
  lastUsedAt: number | null;
}

export default function KeysPage() {
  return (
    <div className="space-y-8">
      <header>
        <h1 className="text-2xl font-semibold text-zinc-100">API Keys</h1>
        <p className="text-sm text-muted">
          Manage your Gemini key pool and the proxy tokens used to call this service.
        </p>
      </header>
      <UpstreamSection />
      <ProxySection />
    </div>
  );
}

// ----------------------------- Upstream keys ------------------------------

function UpstreamSection() {
  const [keys, setKeys] = useState<UpstreamKey[]>([]);
  const [label, setLabel] = useState("");
  const [keyVal, setKeyVal] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { keys } = await api.listUpstream();
      setKeys(keys);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load keys");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    if (!keyVal.trim()) return;
    setBusy(true);
    try {
      await api.addUpstream(label.trim(), keyVal.trim());
      setLabel("");
      setKeyVal("");
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to add key");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!confirm("Delete this Gemini key from the pool?")) return;
    await api.deleteUpstream(id);
    await load();
  }

  async function toggleDisabled(k: UpstreamKey) {
    await api.patchUpstream(k.id, {
      status: k.status === "disabled" ? "active" : "disabled",
    });
    await load();
  }

  async function resetCooldown(id: string) {
    await api.patchUpstream(id, { resetCooldown: true });
    await load();
  }

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-medium text-zinc-100">Gemini keys (rotation pool)</h2>

      <form onSubmit={add} className="card flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="sm:w-44">
          <label className="label">Label (optional)</label>
          <input
            className="input"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Project A"
          />
        </div>
        <div className="flex-1">
          <label className="label">Gemini API key</label>
          <input
            className="input font-mono"
            value={keyVal}
            onChange={(e) => setKeyVal(e.target.value)}
            placeholder="AIza..."
            autoComplete="off"
          />
        </div>
        <button className="btn-primary" disabled={busy}>
          {busy ? "Adding…" : "Add key"}
        </button>
      </form>

      {err && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-2 text-sm text-danger">
          {err}
        </div>
      )}

      {keys.length === 0 ? (
        <p className="text-sm text-muted">No keys yet. Add at least one to start rotating.</p>
      ) : (
        <ul className="space-y-2">
          {keys.map((k) => (
            <li key={k.id} className="card flex items-center justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-zinc-100">{k.label}</span>
                  <StatusBadge status={k.status} />
                </div>
                <div className="font-mono text-xs text-muted">{k.keyMask}</div>
                {k.lastError && (
                  <div className="mt-1 truncate text-xs text-danger/80" title={k.lastError}>
                    {k.lastError}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <span className="hidden text-xs text-muted sm:block">
                  ✓ {k.successCount} · ✗ {k.errorCount}
                </span>
                {k.status === "cooling" && (
                  <button onClick={() => resetCooldown(k.id)} className="btn-ghost px-2 py-1 text-xs">
                    Reset
                  </button>
                )}
                <button onClick={() => toggleDisabled(k)} className="btn-ghost px-2 py-1 text-xs">
                  {k.status === "disabled" ? "Enable" : "Disable"}
                </button>
                <button onClick={() => remove(k.id)} className="btn-danger px-2 py-1 text-xs">
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ------------------------------ Proxy tokens ------------------------------

function ProxySection() {
  const [keys, setKeys] = useState<ProxyKey[]>([]);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [useCustomKey, setUseCustomKey] = useState(false);
  const [customKey, setCustomKey] = useState("");

  const load = useCallback(async () => {
    try {
      const { keys } = await api.listProxy();
      setKeys(keys);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load tokens");
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function mint(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const { token } = await api.addProxy(label.trim(), useCustomKey ? customKey : undefined);
      setNewToken(token);
      setLabel("");
      setCustomKey("");
      setUseCustomKey(false);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to create token");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    if (!confirm("Revoke this proxy token? Apps using it will stop working.")) return;
    await api.deleteProxy(id);
    await load();
  }

  async function toggle(k: ProxyKey) {
    await api.patchProxy(k.id, { enabled: !k.enabled });
    await load();
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const geminiBaseUrl = `${origin}/api/gemini`;
  const openaiBaseUrl = `${origin}/v1`;

  return (
    <section className="space-y-4">
      <h2 className="text-lg font-medium text-zinc-100">Proxy tokens (call this service)</h2>
      <div className="space-y-1 text-sm text-muted">
        <p>
          Use a token below as your API key. Two base URLs are available:
        </p>
        <p>
          Gemini SDK{" "}
          <code className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs text-accent">
            {geminiBaseUrl}
          </code>
        </p>
        <p>
          OpenAI SDK{" "}
          <code className="rounded bg-panel2 px-1.5 py-0.5 font-mono text-xs text-accent">
            {openaiBaseUrl}
          </code>{" "}
          — works with <code className="font-mono text-xs">chat/completions</code>,{" "}
          <code className="font-mono text-xs">embeddings</code>, and{" "}
          <code className="font-mono text-xs">models</code>.
        </p>
      </div>

      <form onSubmit={mint} className="card flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label className="label">Label (optional)</label>
            <input
              className="input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="My app"
            />
          </div>
          <button className="btn-primary" disabled={busy}>
            {busy ? "Creating…" : "Create token"}
          </button>
        </div>

        <div className="flex items-center gap-4 text-sm">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name="keyMode"
              checked={!useCustomKey}
              onChange={() => { setUseCustomKey(false); setCustomKey(""); }}
              className="accent-ok"
            />
            <span className="text-zinc-300">Auto-generate</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name="keyMode"
              checked={useCustomKey}
              onChange={() => setUseCustomKey(true)}
              className="accent-ok"
            />
            <span className="text-zinc-300">Use custom key</span>
          </label>
        </div>

        {useCustomKey && (
          <div>
            <label className="label">Custom API key</label>
            <input
              className="input font-mono"
              value={customKey}
              onChange={(e) => setCustomKey(e.target.value)}
              placeholder="your-custom-api-key"
              autoComplete="off"
            />
            <p className="mt-1 text-xs text-muted">
              Min 8 characters. Letters, numbers, and <code>- _ . /</code> only.
            </p>
          </div>
        )}
      </form>

      {newToken && (
        <div className="rounded-lg border border-ok/30 bg-ok/10 p-4">
          <div className="mb-1 text-sm font-medium text-ok">
            Token created — copy it now, it won't be shown again.
          </div>
          <div className="flex items-center gap-2">
            <code className="flex-1 overflow-x-auto rounded bg-bg px-3 py-2 font-mono text-xs text-zinc-100">
              {newToken}
            </code>
            <button
              onClick={() => navigator.clipboard?.writeText(newToken)}
              className="btn-ghost px-3 py-2 text-xs"
            >
              Copy
            </button>
            <button onClick={() => setNewToken(null)} className="btn-ghost px-3 py-2 text-xs">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {err && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-2 text-sm text-danger">
          {err}
        </div>
      )}

      {keys.length === 0 ? (
        <p className="text-sm text-muted">No proxy tokens yet.</p>
      ) : (
        <ul className="space-y-2">
          {keys.map((k) => (
            <li key={k.id} className="card flex items-center justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-zinc-100">{k.label}</span>
                  <span className={`badge ${k.enabled ? "bg-ok/20 text-ok" : "bg-muted/20 text-muted"}`}>
                    {k.enabled ? "enabled" : "disabled"}
                  </span>
                  {k.isCustom && (
                    <span className="badge bg-accent/20 text-accent">custom</span>
                  )}
                </div>
                <div className="font-mono text-xs text-muted">{k.tokenPreview}</div>
              </div>
              <div className="flex items-center gap-2">
                <span className="hidden text-xs text-muted sm:block">{k.requestCount} reqs</span>
                <button onClick={() => toggle(k)} className="btn-ghost px-2 py-1 text-xs">
                  {k.enabled ? "Disable" : "Enable"}
                </button>
                <button onClick={() => remove(k.id)} className="btn-danger px-2 py-1 text-xs">
                  Revoke
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StatusBadge({ status }: { status: "active" | "cooling" | "disabled" }) {
  const map = {
    active: "bg-ok/20 text-ok",
    cooling: "bg-warn/20 text-warn",
    disabled: "bg-muted/20 text-muted",
  };
  return <span className={`badge ${map[status]}`}>{status}</span>;
}
