import type { CookieOptionsWithName } from "@supabase/ssr";

/** Fixed cookie name: the browser (127.0.0.1) and the container (host.docker.internal) see different URLs. */
export const COOKIE_OPTIONS: CookieOptionsWithName = { name: "sb-hsa-auth" };

export function publicUrl(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
}
export function publicAnonKey(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
}
/** Server-side URL (may differ from the public one inside Docker). */
export function serverUrl(): string {
  return process.env.SUPABASE_URL ?? publicUrl();
}
