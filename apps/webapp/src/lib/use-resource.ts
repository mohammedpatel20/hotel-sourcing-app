// Minimal data hook: fetch, refetch on realtime changes (debounced) + slow polling fallback, local patching via setData.
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";

export type RealtimeTable = "hotels" | "clips" | "jobs" | "reels" | "workers" | "profiles";

export function useRealtime(tables: RealtimeTable[], onChange: () => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const key = tables.join(",");
  useEffect(() => {
    if (!key) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fire = () => {
      clearTimeout(timer);
      timer = setTimeout(() => cb.current(), 250);
    };
    let ch = supabase.channel(`ui-${key}-${Math.random().toString(36).slice(2, 8)}`);
    for (const table of key.split(",")) ch = ch.on("postgres_changes", { event: "*", schema: "public", table }, fire);
    ch.subscribe();
    const poll = setInterval(() => document.visibilityState === "visible" && cb.current(), 20_000);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      void supabase.removeChannel(ch);
    };
  }, [key]);
}

export function useResource<T>(fetcher: () => Promise<T>, deps: unknown[], tables: RealtimeTable[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const seq = useRef(0);

  const reload = useCallback(async () => {
    const my = ++seq.current;
    try {
      const d = await fetchRef.current();
      if (my === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (my === seq.current) setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, deps);
  useRealtime(tables, () => void reload());
  return { data, setData, error, loading, reload };
}
