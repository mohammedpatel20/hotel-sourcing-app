import { IS_MOCK } from "./mock-mode";

/** Thin wrapper over the browser Supabase client (BE: `createClient()` in lib/supabase/client). Mock mode sets a flag only. */
const MOCK_KEY = "hsa_mock_auth";

export async function signIn(email: string, password: string): Promise<{ error?: string }> {
  if (IS_MOCK) {
    document.cookie = `${MOCK_KEY}=1; path=/; max-age=86400`;
    return {};
  }
  const { createClient } = await import("@/lib/supabase/client");
  const { error } = await createClient().auth.signInWithPassword({ email, password });
  return error ? { error: error.message } : {};
}

export async function signOut(): Promise<void> {
  if (IS_MOCK) {
    document.cookie = `${MOCK_KEY}=; path=/; max-age=0`;
    return;
  }
  const { createClient } = await import("@/lib/supabase/client");
  await createClient().auth.signOut();
}
