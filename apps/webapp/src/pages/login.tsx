import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { useAuth } from "../lib/auth";
import { supabase, supabaseConfigured } from "../lib/supabase";
import { createLogger } from "../lib/log";
import { Button, ErrorText, Input } from "../components/ui";

const log = createLogger("login");

/** Where reset/invite emails send the user back to: app origin + Vite base (e.g. https://owner.github.io/repo/). */
const authRedirectUrl = () => `${window.location.origin}${import.meta.env.BASE_URL}`;

export function LoginPage() {
  const { session, signIn } = useAuth();
  const [mode, setMode] = useState<"login" | "forgot">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    if (mode === "login") {
      const err = await signIn(email, password);
      if (err) setError(err);
    } else {
      const { error: err } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: authRedirectUrl() });
      if (err) {
        log.warn({ err: err.message }, "reset mail failed");
        setError(err.message);
      } else {
        log.info("reset mail requested");
        setSent(true);
      }
    }
    setBusy(false);
  }

  const switchMode = (m: "login" | "forgot") => {
    setMode(m);
    setError(null);
    setSent(false);
  };

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={onSubmit} className="w-full max-w-xs space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm" data-testid="login-form">
        <h1 className="text-base font-semibold">{mode === "login" ? "Hotel Video QC" : "Reset password"}</h1>
        {!supabaseConfigured && <ErrorText>Supabase is not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).</ErrorText>}
        <label className="block space-y-1">
          <span className="text-xs text-slate-600">Email</span>
          <Input type="email" required autoComplete="username" data-testid="login-email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        {mode === "login" ? (
          <label className="block space-y-1">
            <span className="text-xs text-slate-600">Password</span>
            <Input type="password" required autoComplete="current-password" data-testid="login-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
        ) : (
          <p className="text-[11px] text-slate-500">We email you a link to choose a new password.</p>
        )}
        {error && <ErrorText>{error}</ErrorText>}
        {sent && <p className="text-xs text-emerald-700" data-testid="forgot-sent">If an account exists for {email}, a reset link is on its way. Check your inbox.</p>}
        {mode === "login" ? (
          <Button type="submit" className="w-full" disabled={busy} data-testid="login-submit">{busy ? "Signing in..." : "Sign in"}</Button>
        ) : (
          <Button type="submit" className="w-full" disabled={busy || sent} data-testid="forgot-submit">{busy ? "Sending..." : "Send reset link"}</Button>
        )}
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-400">Invite only. Ask an admin for an account.</span>
          {mode === "login" ? (
            <button type="button" className="text-blue-600 underline" data-testid="forgot-open" onClick={() => switchMode("forgot")}>Forgot password?</button>
          ) : (
            <button type="button" className="text-blue-600 underline" data-testid="forgot-back" onClick={() => switchMode("login")}>Back to sign in</button>
          )}
        </div>
      </form>
    </div>
  );
}
