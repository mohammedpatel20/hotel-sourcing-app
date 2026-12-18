import type { RunnerRow } from "@hsa/shared/schemas";

export const STALE_MS = 2 * 60 * 1000;

export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "-";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function countdown(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

/** offline if last_seen older than 2 min; paused if paused_until in the future (or status paused). */
export function runnerState(r: RunnerRow, now = Date.now()): "online" | "paused" | "offline" {
  if (now - new Date(r.last_seen).getTime() > STALE_MS) return "offline";
  if ((r.paused_until && new Date(r.paused_until).getTime() > now) || r.status === "paused") return "paused";
  return "online";
}

export const categoryName = (slug: string, cats: readonly { slug: string; name: string }[]) =>
  cats.find((c) => c.slug === slug)?.name ?? slug;
