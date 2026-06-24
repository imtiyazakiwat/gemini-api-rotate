"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api-client";

export default function PlaygroundPage() {
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState("");
  const [modelSource, setModelSource] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [systemInstruction, setSystemInstruction] = useState("");
  const [temperature, setTemperature] = useState(0.7);
  const [stream, setStream] = useState(true);
  const [busy, setBusy] = useState(false);
  const [output, setOutput] = useState("");
  const [meta, setMeta] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    api
      .models()
      .then(({ models, source }) => {
        setModels(models);
        setModelSource(source);
        if (models.length) setModel(models[0]);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : "Failed to load models"));
  }, []);

  async function run() {
    if (!prompt.trim() || !model) return;
    setBusy(true);
    setOutput("");
    setMeta(null);
    setErr(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await api.playground({
        model,
        prompt,
        stream,
        temperature,
        systemInstruction: systemInstruction.trim() || undefined,
      });

      if (!res.ok) {
        const text = await res.text();
        let msg = text;
        try {
          msg = JSON.parse(text)?.error?.message || text;
        } catch {
          /* keep raw */
        }
        setErr(msg);
        return;
      }

      if (stream) {
        await consumeStream(res, controller, (delta) => setOutput((o) => o + delta), setMeta);
      } else {
        const data = await res.json();
        const text = extractText(data.data);
        setOutput(text);
        const u = data.data?.usageMetadata;
        setMeta(
          `key: ${data.keyLabel ?? data.keyId ?? "—"}${
            u ? ` · ${u.totalTokenCount ?? "?"} tokens` : ""
          }`
        );
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setErr(e instanceof Error ? e.message : "Request failed");
      }
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }

  function stop() {
    abortRef.current?.abort();
    setBusy(false);
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold text-zinc-100">Playground</h1>
        <p className="text-sm text-muted">
          Test generation through your rotation pool.
          {modelSource && <span className="ml-1 text-xs">({modelSource} models)</span>}
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Controls */}
        <div className="space-y-4">
          <div className="card space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">Model</label>
                <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
                  {models.length === 0 && <option value="">Loading…</option>}
                  {models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Temperature: {temperature.toFixed(2)}</label>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.05}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="mt-3 w-full accent-indigo-500"
                />
              </div>
            </div>

            <div>
              <label className="label">System instruction (optional)</label>
              <textarea
                className="input min-h-[60px] resize-y"
                value={systemInstruction}
                onChange={(e) => setSystemInstruction(e.target.value)}
                placeholder="You are a helpful assistant."
              />
            </div>

            <div>
              <label className="label">Prompt</label>
              <textarea
                className="input min-h-[140px] resize-y"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Ask anything…"
              />
            </div>

            <div className="flex items-center justify-between">
              <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-200">
                <input
                  type="checkbox"
                  checked={stream}
                  onChange={(e) => setStream(e.target.checked)}
                  className="h-4 w-4 accent-indigo-500"
                />
                Stream response
              </label>
              {busy ? (
                <button onClick={stop} className="btn-ghost">
                  Stop
                </button>
              ) : (
                <button onClick={run} className="btn-primary" disabled={!prompt.trim() || !model}>
                  Run
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Output */}
        <div className="card flex min-h-[300px] flex-col">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs uppercase tracking-wide text-muted">Output</span>
            {output && (
              <button
                onClick={() => navigator.clipboard?.writeText(output)}
                className="text-xs text-accent hover:underline"
              >
                Copy
              </button>
            )}
          </div>

          {err && (
            <div className="mb-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              {err}
            </div>
          )}

          <div className="flex-1 whitespace-pre-wrap break-words text-sm text-zinc-100">
            {output || (busy ? "…" : <span className="text-muted">Response appears here.</span>)}
            {busy && stream && <span className="ml-0.5 animate-pulse">▋</span>}
          </div>

          {meta && <div className="mt-3 border-t border-border pt-2 text-xs text-muted">{meta}</div>}
        </div>
      </div>
    </div>
  );
}

// Parse a Gemini SSE stream and emit text deltas.
async function consumeStream(
  res: Response,
  controller: AbortController,
  onDelta: (text: string) => void,
  onMeta: (m: string) => void
) {
  const reader = res.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let buffer = "";
  let totalTokens: number | null = null;

  while (true) {
    if (controller.signal.aborted) {
      reader.cancel().catch(() => {});
      break;
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    // SSE frames are separated by double newlines.
    const frames = buffer.split("\n\n");
    buffer = frames.pop() || "";
    for (const frame of frames) {
      const line = frame.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const obj = JSON.parse(payload);
        const text = extractText(obj);
        if (text) onDelta(text);
        if (obj?.usageMetadata?.totalTokenCount != null)
          totalTokens = obj.usageMetadata.totalTokenCount;
      } catch {
        /* partial frame, skip */
      }
    }
  }
  if (totalTokens != null) onMeta(`${totalTokens} tokens`);
}

function extractText(obj: any): string {
  const parts = obj?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  return parts.map((p: any) => p?.text || "").join("");
}
