"use client";
import { useEffect, useRef } from "react";
import { IS_MOCK } from "./mock-mode";

export type RealtimeTable = "hotels" | "clips" | "jobs" | "runners";

/** Subscribe to postgres_changes on the given tables; calls onChange (debounced). No-op in mock mode. Returns unsubscribe. */
export function subscribeTables(tables: RealtimeTable[], onChange: () => void): () => void {
  if (IS_MOCK) return () => {};
  let cancelled = false;
  let cleanup: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, 150);
  };
  void import("@/lib/supabase/client").then(({ createClient }) => {
    if (cancelled) return;
    const sb = createClient();
    let ch = sb.channel(`ui-${tables.join("-")}-${Math.random().toString(36).slice(2, 8)}`);
    for (const table of tables) ch = ch.on("postgres_changes", { event: "*", schema: "public", table }, fire);
    ch.subscribe();
    cleanup = () => void sb.removeChannel(ch);
  });
  return () => {
    cancelled = true;
    clearTimeout(timer);
    cleanup?.();
  };
}

/** Hook form: keeps the latest callback, resubscribes only when the table list changes. */
export function useRealtime(tables: RealtimeTable[], onChange: () => void) {
  const cb = useRef(onChange);
  cb.current = onChange;
  const key = tables.join(",");
  useEffect(() => subscribeTables(key.split(",") as RealtimeTable[], () => cb.current()), [key]);
}
