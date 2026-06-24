"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";

export default function LoginPage() {
  const { user, loading, signIn, signUp } = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) router.replace("/dashboard");
  }, [user, loading, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!email.trim() || password.length < 6) {
      setError("Enter a valid email and a password of at least 6 characters.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signin") await signIn(email.trim(), password);
      else await signUp(email.trim(), password);
      router.replace("/dashboard");
    } catch (err) {
      setError(friendly(err instanceof Error ? err.message : "Authentication failed."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-gradient-to-br from-accent to-accent2 text-xl font-bold">
            ↻
          </div>
          <h1 className="text-xl font-semibold text-zinc-100">Gemini Key Rotator</h1>
          <p className="mt-1 text-sm text-muted">
            Quota-aware rotation across your Gemini keys.
          </p>
        </div>

        <form onSubmit={submit} className="card space-y-4">
          <div className="flex rounded-lg border border-border bg-panel2 p-1 text-sm">
            <button
              type="button"
              onClick={() => setMode("signin")}
              className={`flex-1 rounded-md py-1.5 transition-colors ${
                mode === "signin" ? "bg-accent text-white" : "text-muted hover:text-zinc-200"
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => setMode("signup")}
              className={`flex-1 rounded-md py-1.5 transition-colors ${
                mode === "signup" ? "bg-accent text-white" : "text-muted hover:text-zinc-200"
              }`}
            >
              Sign up
            </button>
          </div>

          <div>
            <label className="label">Email</label>
            <input
              type="email"
              className="input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
            />
          </div>
          <div>
            <label className="label">Password</label>
            <input
              type="password"
              className="input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
            />
          </div>

          {error && (
            <div className="rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
              {error}
            </div>
          )}

          <button type="submit" className="btn-primary w-full" disabled={busy}>
            {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}
          </button>
        </form>
      </div>
    </div>
  );
}

function friendly(msg: string): string {
  if (msg.includes("auth/invalid-credential") || msg.includes("auth/wrong-password"))
    return "Incorrect email or password.";
  if (msg.includes("auth/user-not-found")) return "No account found with that email.";
  if (msg.includes("auth/email-already-in-use")) return "That email is already registered.";
  if (msg.includes("auth/invalid-email")) return "That email address looks invalid.";
  if (msg.includes("auth/weak-password")) return "Password should be at least 6 characters.";
  if (msg.includes("auth/too-many-requests")) return "Too many attempts. Try again later.";
  if (msg.includes("api-key-not-valid") || msg.includes("auth/invalid-api-key"))
    return "Firebase web config is missing or invalid. Check NEXT_PUBLIC_FIREBASE_* env vars.";
  return msg;
}
