import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@hsa/shared";
import { COOKIE_OPTIONS } from "./config";

/** Browser client (anon key, session cookie). Use for auth and Realtime only. */
export function createClient() {
  return createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    { cookieOptions: COOKIE_OPTIONS },
  );
}
