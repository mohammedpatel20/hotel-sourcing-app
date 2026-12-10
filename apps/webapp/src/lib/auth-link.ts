// Email links (invite, password recovery) land on the app root. HashRouter owns `#/...`, so Supabase's implicit-flow
// fragment `#access_token=...&type=recovery` would be read as a route. We therefore turn off detectSessionInUrl
// (src/lib/supabase.ts) and consume the link here, BEFORE the router mounts (main.tsx awaits this), then rewrite the URL
// to `#/set-password`. Supported shapes:
//   1. `#access_token=..&refresh_token=..&type=invite|recovery`  (default Supabase email templates, implicit flow)
//   2. `?token_hash=..&type=invite|recovery`                       (custom templates, see docs/web/DEPLOY.md; any browser)
//   3. `?code=..`                                                  (PKCE; works only in the browser that asked for the mail)
//   4. `#error=..&error_code=..&error_description=..`              (expired/used link)
import type { EmailOtpType } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { createLogger } from "./log";

const log = createLogger("auth-link");

export interface AuthLinkResult {
  /** link type from the URL (invite, recovery, magiclink, signup, ...) or null when unknown */
  type: string | null;
  /** user-facing error (expired link etc.); null on success */
  error: string | null;
}

/** Set once by handleAuthLink when the page was opened from an email link; read by the set-password page. */
export let authLinkResult: AuthLinkResult | null = null;

const OTP_TYPES = new Set(["invite", "recovery", "magiclink", "signup", "email", "email_change"]);

/** Parse the auth params of a URL; null when the URL is a normal app URL (`#/...`). Exported for tests. */
export function parseAuthLink(href: string): Record<string, string> | null {
  const url = new URL(href);
  const out: Record<string, string> = {};
  url.searchParams.forEach((v, k) => (out[k] = v));
  const hash = url.hash.replace(/^#/, "");
  if (hash && !hash.startsWith("/")) new URLSearchParams(hash).forEach((v, k) => (out[k] = v));
  const isAuth = Boolean(out.access_token || out.token_hash || out.code || out.error || out.error_code || out.error_description);
  return isAuth ? out : null;
}

/** Consume an auth link in the current URL (if any). Never throws. */
export async function handleAuthLink(): Promise<void> {
  const p = parseAuthLink(window.location.href);
  if (!p) return;
  const type = p.type ?? null;
  let error: string | null = null;
  try {
    if (p.error || p.error_code || p.error_description) {
      error = p.error_code === "otp_expired" ? "This link has expired or was already used." : (p.error_description ?? p.error ?? "Link error");
    } else if (p.access_token && p.refresh_token) {
      const r = await supabase.auth.setSession({ access_token: p.access_token, refresh_token: p.refresh_token });
      if (r.error) error = r.error.message;
    } else if (p.token_hash && type && OTP_TYPES.has(type)) {
      const r = await supabase.auth.verifyOtp({ token_hash: p.token_hash, type: type as EmailOtpType });
      if (r.error) error = r.error.message;
    } else if (p.code) {
      const r = await supabase.auth.exchangeCodeForSession(p.code);
      if (r.error) error = "This link must be opened in the browser where the reset was requested. Request a new one.";
    } else {
      error = "Incomplete sign-in link.";
    }
  } catch (e) {
    error = e instanceof Error ? e.message : "Link could not be verified";
  }
  authLinkResult = { type, error };
  // Never log tokens: only the type and outcome.
  if (error) log.warn({ kind: type ?? "unknown", err: error }, "auth link failed");
  else log.info({ kind: type ?? "unknown" }, "auth link accepted");
  // Drop query + fragment (tokens) from the address bar/history, then route.
  const goSetPassword = error !== null || type === "invite" || type === "recovery";
  window.history.replaceState(null, "", `${window.location.pathname}#/${goSetPassword ? "set-password" : ""}`);
}
