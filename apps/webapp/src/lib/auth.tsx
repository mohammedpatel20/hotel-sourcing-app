// Session + profile (role) context. Email + password sign-in; role comes from public.profiles.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "./supabase";
import { createLogger, setLogSink } from "./log";
import type { Profile } from "./types";

const log = createLogger("auth");

interface AuthState {
  session: Session | null;
  profile: Profile | null;
  /** true until the initial session (and profile) lookup finishes */
  loading: boolean;
  profileError: string | null;
  signIn(email: string, password: string): Promise<string | null>;
  signOut(): Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [profileError, setProfileError] = useState<string | null>(null);

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null);
      return;
    }
    const { data, error } = await supabase.from("profiles").select("*").eq("user_id", s.user.id).maybeSingle();
    if (error) {
      log.warn({ err: error.message }, "profile load failed");
      setProfileError(error.message);
      setProfile(null);
    } else {
      setProfileError(data ? null : "No team profile for this account. Ask an admin to add you.");
      setProfile((data as Profile | null) ?? null);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void supabase.auth.getSession().then(async ({ data }) => {
      if (!alive) return;
      setSession(data.session);
      await loadProfile(data.session);
      if (alive) setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      setSession(s);
      if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "USER_UPDATED") void loadProfile(s);
    });
    return () => {
      alive = false;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  // Ship warn/error logs to `events` while signed in (best effort, never throws).
  useEffect(() => {
    if (!session) {
      setLogSink(null);
      return;
    }
    setLogSink((entry) => {
      void supabase.from("events").insert({ entity: "app", entity_id: "webapp", kind: "client_log", data: entry }).then(() => {}, () => {});
    });
    return () => setLogSink(null);
  }, [session]);

  const signIn = useCallback(async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      log.warn({ err: error.message }, "sign in failed");
      return error.message;
    }
    log.info("signed in");
    return null;
  }, []);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  return <Ctx.Provider value={{ session, profile, loading, profileError, signIn, signOut }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}

export const isAdmin = (p: Profile | null) => p?.role === "admin";
