import { useState, type FormEvent } from "react";
import { Navigate } from "react-router";
import { useAuth } from "../lib/auth";
import { supabaseConfigured } from "../lib/supabase";
import { Button, ErrorText, Input } from "../components/ui";

export function LoginPage() {
  const { session, signIn } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (session) return <Navigate to="/" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const err = await signIn(email, password);
    if (err) setError(err);
    setBusy(false);
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <form onSubmit={onSubmit} className="w-full max-w-xs space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm" data-testid="login-form">
        <h1 className="text-base font-semibold">Hotel Video QC</h1>
        {!supabaseConfigured && <ErrorText>Supabase is not configured (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY).</ErrorText>}
        <label className="block space-y-1">
          <span className="text-xs text-slate-600">Email</span>
          <Input type="email" required autoComplete="username" data-testid="login-email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label className="block space-y-1">
          <span className="text-xs text-slate-600">Password</span>
          <Input type="password" required autoComplete="current-password" data-testid="login-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && <ErrorText>{error}</ErrorText>}
        <Button type="submit" className="w-full" disabled={busy} data-testid="login-submit">{busy ? "Signing in..." : "Sign in"}</Button>
        <p className="text-[11px] text-slate-400">Invite only. Ask an admin for an account.</p>
      </form>
    </div>
  );
}
