import { createClient } from "@supabase/supabase-js";
import type { Database } from "../db-types";
import type { Db } from "./types";

/** Service-role Supabase client for workers (no session persistence). Reads SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY. */
export function createServiceClient(
  url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SERVICE_ROLE_KEY,
): Db {
  if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set");
  return createClient<Database>(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
