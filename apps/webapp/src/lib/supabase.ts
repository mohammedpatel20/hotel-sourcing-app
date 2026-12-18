// Supabase client for the browser: anon key + the signed-in user's session (RLS applies). Never a service key here.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL ?? "";
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY ?? "";

export const supabaseConfigured = Boolean(SUPABASE_URL && ANON_KEY);

// detectSessionInUrl is off: email links are consumed by ./auth-link.ts before the HashRouter mounts.
/** Untyped on purpose until ARC regenerates packages/shared/src/db-types.ts with the web tables; rows are cast to ./types. */
export const supabase: SupabaseClient = createClient(SUPABASE_URL || "http://127.0.0.1:55321", ANON_KEY || "missing-anon-key", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: "hsa-webapp-auth" },
});

/** Throw on PostgREST error, return data. */
export function check<T>(r: { data: T; error: { message: string; code?: string } | null }): T {
  if (r.error) throw new DbError(r.error.message, r.error.code);
  return r.data;
}

export class DbError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}
