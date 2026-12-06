"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiClientError } from "@/lib/api-client";
import { useRealtime, type RealtimeTable } from "./realtime";

/** Minimal data hook: fetch, refetch on realtime, local patching via setData. */
export function useResource<T>(fetcher: () => Promise<T>, deps: unknown[], tables: RealtimeTable[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiClientError | null>(null);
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
      if (my === seq.current) setError(e instanceof ApiClientError ? e : new ApiClientError("internal", String(e), 0));
    } finally {
      if (my === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void reload(); }, deps);
  useRealtime(tables, () => void reload());
  return { data, setData, error, loading, reload };
}
