// Pure aggregation + formatting for scripts/ops/cost-report.ts (W6.2). No I/O here, so it is unit-tested
// (scripts/ops/test/cost-report.test.ts).

export interface LlmEvent {
  hotel_id: string | null;
  user_id: string | null;
  created_at: string;
  data: { agent?: string; model?: string; costUsd?: number | string; replay?: boolean; inputTokens?: number; outputTokens?: number } | null;
}
export interface HotelRow { id: string; portal_id: string | null; name: string | null; status: string | null; owner_id: string | null }
export interface ProfileRow { user_id: string; display_name: string | null }

export interface Bucket { calls: number; liveCalls: number; costUsd: number; inputTokens: number; outputTokens: number }
export interface HotelCost extends Bucket { hotelId: string; portalId: string; name: string; status: string; owner: string; over: boolean }
export interface CostReport {
  total: Bucket;
  hotels: HotelCost[]; // sorted by cost desc
  users: (Bucket & { userId: string; name: string })[];
  agents: (Bucket & { agent: string })[];
  models: (Bucket & { model: string })[];
  unattributed: Bucket; // llm_call events without hotel_id
  exported: { hotels: number; costUsd: number; avgUsd: number | null };
  thresholdUsd: number;
  overThreshold: HotelCost[];
}

const empty = (): Bucket => ({ calls: 0, liveCalls: 0, costUsd: 0, inputTokens: 0, outputTokens: 0 });
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
};
function add(b: Bucket, e: LlmEvent): void {
  const d = e.data ?? {};
  b.calls += 1;
  if (d.replay !== true) b.liveCalls += 1;
  b.costUsd += num(d.costUsd);
  b.inputTokens += num(d.inputTokens);
  b.outputTokens += num(d.outputTokens);
}
function bump<K>(m: Map<K, Bucket>, k: K, e: LlmEvent): void {
  let b = m.get(k);
  if (!b) m.set(k, (b = empty()));
  add(b, e);
}

export function aggregate(events: LlmEvent[], hotels: HotelRow[], profiles: ProfileRow[], thresholdUsd = 0.5): CostReport {
  const userName = new Map(profiles.map((p) => [p.user_id, p.display_name || p.user_id.slice(0, 8)]));
  const nameOf = (id: string | null) => (id ? (userName.get(id) ?? id.slice(0, 8)) : "(none)");
  const total = empty();
  const unattributed = empty();
  const byHotel = new Map<string, Bucket>();
  const byUser = new Map<string, Bucket>();
  const byAgent = new Map<string, Bucket>();
  const byModel = new Map<string, Bucket>();
  for (const e of events) {
    add(total, e);
    if (e.hotel_id) bump(byHotel, e.hotel_id, e);
    else add(unattributed, e);
    bump(byUser, e.user_id ?? "(none)", e);
    bump(byAgent, e.data?.agent ?? "(unknown)", e);
    bump(byModel, e.data?.model ?? "(unknown)", e);
  }
  const hotelById = new Map(hotels.map((h) => [h.id, h]));
  // every known hotel (also those with 0 calls, so exported hotels without LLM cost count in the average)
  const ids = new Set([...hotels.map((h) => h.id), ...byHotel.keys()]);
  const hotelCosts: HotelCost[] = [...ids].map((id) => {
    const h = hotelById.get(id);
    const b = byHotel.get(id) ?? empty();
    return {
      ...b, hotelId: id, portalId: h?.portal_id ?? "?", name: h?.name ?? "(deleted hotel)", status: h?.status ?? "?",
      owner: h ? nameOf(h.owner_id) : "?", over: b.costUsd > thresholdUsd,
    };
  }).sort((a, b) => b.costUsd - a.costUsd || a.portalId.localeCompare(b.portalId));
  const exportedRows = hotelCosts.filter((h) => h.status === "exported");
  const exportedCost = exportedRows.reduce((s, h) => s + h.costUsd, 0);
  const sorted = <T extends Bucket>(xs: T[]) => xs.sort((a, b) => b.costUsd - a.costUsd || b.calls - a.calls);
  return {
    total,
    hotels: hotelCosts,
    users: sorted([...byUser].map(([userId, b]) => ({ ...b, userId, name: userId === "(none)" ? "(none)" : nameOf(userId) }))),
    agents: sorted([...byAgent].map(([agent, b]) => ({ ...b, agent }))),
    models: sorted([...byModel].map(([model, b]) => ({ ...b, model }))),
    unattributed,
    exported: { hotels: exportedRows.length, costUsd: exportedCost, avgUsd: exportedRows.length ? exportedCost / exportedRows.length : null },
    thresholdUsd,
    overThreshold: hotelCosts.filter((h) => h.over),
  };
}

const usd = (n: number) => `$${n.toFixed(4)}`;
function table(head: string[], rows: string[][]): string {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const right = head.map((h) => ["calls", "live", "cost"].includes(h));
  const line = (r: string[]) => r.map((c, i) => (right[i] ? c.padStart(w[i]!) : c.padEnd(w[i]!))).join("  ").trimEnd();
  return [line(head), line(w.map((n) => "-".repeat(n))), ...rows.map(line)].join("\n");
}
const cells = (b: Bucket) => [String(b.calls), String(b.liveCalls), usd(b.costUsd)];

/** Plain-text report. `hotelLimit` caps the per-hotel table (flagged hotels are always listed in their own section). */
export function formatReport(r: CostReport, opts: { hotelLimit?: number; source?: string; since?: string } = {}): string {
  const out: string[] = [];
  out.push(`LLM cost report${opts.source ? ` — ${opts.source}` : ""}${opts.since ? ` — since ${opts.since}` : ""}`);
  out.push(`Total: ${r.total.calls} calls (${r.total.liveCalls} live, ${r.total.calls - r.total.liveCalls} replay), ${usd(r.total.costUsd)}; tokens in ${r.total.inputTokens}, out ${r.total.outputTokens}`);
  out.push(`Exported hotels: ${r.exported.hotels}, cost ${usd(r.exported.costUsd)}, avg per exported hotel ${r.exported.avgUsd === null ? "n/a" : usd(r.exported.avgUsd)}`);
  if (r.unattributed.calls) out.push(`Without hotel: ${r.unattributed.calls} calls, ${usd(r.unattributed.costUsd)}`);
  out.push("");
  out.push(r.overThreshold.length
    ? `OVER ${usd(r.thresholdUsd)} PER HOTEL (${r.overThreshold.length}):\n` + r.overThreshold.map((h) => `  !! ${h.portalId} ${h.name} (${h.status}, ${h.owner}): ${usd(h.costUsd)}`).join("\n")
    : `No hotel over ${usd(r.thresholdUsd)}.`);
  const limit = opts.hotelLimit ?? 50;
  const hs = r.hotels.filter((h) => h.calls > 0 || h.status === "exported");
  out.push("", `Per hotel (${hs.length} with LLM calls or exported${hs.length > limit ? `, top ${limit}` : ""}):`);
  out.push(table(["hotel", "name", "status", "owner", "calls", "live", "cost", ""],
    hs.slice(0, limit).map((h) => [h.portalId, h.name.slice(0, 32), h.status, h.owner, ...cells(h), h.over ? "OVER" : ""])));
  out.push("", "Per user:", table(["user", "calls", "live", "cost"], r.users.map((u) => [u.name, ...cells(u)])));
  out.push("", "Per agent:", table(["agent", "calls", "live", "cost"], r.agents.map((a) => [a.agent, ...cells(a)])));
  out.push("", "Per model:", table(["model", "calls", "live", "cost"], r.models.map((m) => [m.model, ...cells(m)])));
  return out.join("\n");
}
