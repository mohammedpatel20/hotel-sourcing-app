import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "@hsa/shared";
import { COOKIE_OPTIONS, publicAnonKey, serverUrl } from "./config";

/** Session client for server components and route handlers (RLS role `authenticated`). */
export async function createClient() {
  const store = await cookies();
  return createServerClient<Database>(serverUrl(), publicAnonKey(), {
    cookieOptions: COOKIE_OPTIONS,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          for (const { name, value, options } of list) store.set(name, value, options);
        } catch {
          /* called from a server component: middleware refreshes the session */
        }
      },
    },
  });
}
