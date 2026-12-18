// #/set-password: reached from an invite or password-recovery email (see src/lib/auth-link.ts), or by a signed-in user
// who wants a new password. Outside RequireAuth on purpose: invited users are inactive until an admin activates them.
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { useAuth } from "../lib/auth";
import { authLinkResult } from "../lib/auth-link";
import { supabase } from "../lib/supabase";
import { createLogger } from "../lib/log";
import { Button, ErrorText, Input } from "../components/ui";

const log = createLogger("set-password");
const MIN_PASSWORD = 8;

export function SetPasswordPage() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const invite = authLinkResult?.type === "invite";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < MIN_PASSWORD) return setError(`Use at least ${MIN_PASSWORD} characters.`);
    if (pw !== pw2) return setError("The two passwords do not match.");
    setBusy(true);
    setError(null);
    const { error: err } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (err) {
      log.warn({ err: err.message }, "set password failed");
      return setError(err.message);
    }
    log.info("password set");
    navigate("/", { replace: true });
  }

  const card = "w-full max-w-xs space-y-3 rounded-lg border border-slate-200 bg-white p-5 shadow-sm";
  if (loading) return <p className="p-6 text-xs text-slate-400">Loading...</p>;

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      {!session ? (
        <div className={card} data-testid="set-password-invalid">
          <h1 className="text-base font-semibold">Link not valid</h1>
          <ErrorText>{authLinkResult?.error ?? "Open the link from your invite or password reset email, or sign in first."}</ErrorText>
          <p className="text-[11px] text-slate-500">Request a new link with "Forgot password?" on the sign-in page, or ask an admin to re-send your invite.</p>
          <Link to="/login" className="text-xs text-blue-600 underline">Go to sign in</Link>
        </div>
      ) : (
        <form onSubmit={onSubmit} className={card} data-testid="set-password-form">
          <h1 className="text-base font-semibold">{invite ? "Welcome - choose a password" : "Set a new password"}</h1>
          <p className="text-[11px] text-slate-500">Signed in as <span className="font-medium">{session.user.email}</span></p>
          <label className="block space-y-1">
            <span className="text-xs text-slate-600">New password</span>
            <Input type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" data-testid="set-password-new" value={pw} onChange={(e) => setPw(e.target.value)} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-slate-600">Repeat password</span>
            <Input type="password" required autoComplete="new-password" data-testid="set-password-repeat" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </label>
          {error && <ErrorText>{error}</ErrorText>}
          <Button type="submit" className="w-full" disabled={busy} data-testid="set-password-submit">{busy ? "Saving..." : "Save password"}</Button>
          {invite && <p className="text-[11px] text-slate-400">After this, an admin activates your account on the Team page.</p>}
        </form>
      )}
    </div>
  );
}
