// Minimal in-memory Supabase fake for handler/loop tests: from(...).select/insert/update/upsert with eq/in/not/order,
// maybeSingle/single, and rpc() with the web_* RPCs the pipeline calls (simplified semantics).
type Row = Record<string, any>;
type Res = { data: any; error: { message: string; code?: string } | null };

const UNIQUE: Record<string, string[][]> = {
  clips: [["hotel_id", "category", "slot", "version"]],
  reels: [["hotel_id", "ig_code"]],
  jobs: [["dedupe_key"]],
};

let seq = 0;
const uuid = () => {
  seq++;
  const h = seq.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${h}`;
};

class Query implements PromiseLike<Res> {
  private filters: ((r: Row) => boolean)[] = [];
  private op: "select" | "insert" | "update" | "upsert" = "select";
  private payload: any;
  private conflict: string[] = [];
  private returning = false;
  private mode: "many" | "maybe" | "single" = "many";
  private orders: [string, boolean][] = [];
  constructor(private db: FakeSupabase, private table: string) {}
  select() {
    if (this.op !== "select") this.returning = true;
    return this;
  }
  insert(rows: Row | Row[]) {
    this.op = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  upsert(rows: Row | Row[], o?: { onConflict?: string }) {
    this.op = "upsert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    this.conflict = (o?.onConflict ?? "id").split(",");
    return this;
  }
  eq(c: string, v: any) {
    this.filters.push((r) => r[c] === v);
    return this;
  }
  in(c: string, vs: any[]) {
    this.filters.push((r) => vs.includes(r[c]));
    return this;
  }
  is(c: string, v: null | boolean) {
    this.filters.push((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v));
    return this;
  }
  not(c: string, op: string, v: any) {
    if (op === "is" && v === null) this.filters.push((r) => r[c] !== null && r[c] !== undefined);
    return this;
  }
  order(c: string, o?: { ascending?: boolean }) {
    this.orders.push([c, o?.ascending !== false]);
    return this;
  }
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  then<A, B>(ok?: ((v: Res) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve().then(() => this.exec()).then(ok, bad);
  }
  private exec(): Res {
    const t = this.db.table(this.table);
    const match = (r: Row) => this.filters.every((f) => f(r));
    let out: Row[];
    if (this.op === "select") {
      out = t.filter(match);
      for (const [c, asc] of [...this.orders].reverse()) out = [...out].sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0) * (asc ? 1 : -1));
    } else if (this.op === "update") {
      out = t.filter(match);
      for (const r of out) Object.assign(r, this.payload, { updated_at: this.db.now() });
    } else {
      out = [];
      for (const p of this.payload as Row[]) {
        const keys = this.op === "upsert" ? [this.conflict] : UNIQUE[this.table] ?? [];
        const dup = keys.map((k) => t.find((r) => k.every((c) => r[c] === p[c] && p[c] !== undefined && p[c] !== null))).find(Boolean);
        if (dup && this.op === "upsert") {
          Object.assign(dup, p);
          out.push(dup);
          continue;
        }
        if (dup || (p.id && t.some((r) => r.id === p.id))) return { data: null, error: { message: "duplicate key", code: "23505" } };
        const row = this.db.defaults(this.table, p);
        t.push(row);
        out.push(row);
      }
      if (!this.returning && this.mode === "many") return { data: null, error: null };
    }
    if (this.mode === "many") return { data: out, error: null };
    if (this.mode === "single" && out.length !== 1) return { data: null, error: { message: `expected 1 row, got ${out.length}`, code: "PGRST116" } };
    return { data: out[0] ?? null, error: null };
  }
}

class RpcCall implements PromiseLike<Res> {
  private mode: "many" | "maybe" = "many";
  constructor(private run: () => Res) {}
  maybeSingle() {
    this.mode = "maybe";
    return this;
  }
  single() {
    this.mode = "maybe";
    return this;
  }
  then<A, B>(ok?: ((v: Res) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => {
        const r = this.run();
        if (this.mode === "maybe" && Array.isArray(r.data)) return { data: r.data[0] ?? null, error: r.error };
        return r;
      })
      .then(ok, bad);
  }
}

export class FakeSupabase {
  tables: Record<string, Row[]> = {};
  rpcCalls: { fn: string; args: any }[] = [];
  budgetLeft = 1000;
  igPausedUntil: string | null = null;
  /** override/extend rpc behaviour per test */
  rpcOverrides: Record<string, (args: any) => Res> = {};
  private clock = Date.parse("2026-12-07T00:00:00Z");

  now() {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }
  table(name: string): Row[] {
    return (this.tables[name] ??= []);
  }
  defaults(table: string, p: Row): Row {
    const base: Row = { id: p.id ?? uuid(), created_at: this.now(), updated_at: this.now() };
    if (table === "reels") Object.assign(base, { cover_path: null, scout_category: null, scout_rejects: [], scout_score: null, scouted_at: null, picked: false, pick_rank: null, raw_path: null, raw_local: false, downloaded_at: null, discarded: false, discard_reason: null, width: null, height: null });
    if (table === "clips") Object.assign(base, { cuts: [], issues: [], qc_status: "pending", rating: null, remark: null, checks: [], local_name: null });
    return { ...base, ...p };
  }
  from(table: string) {
    return new Query(this, table);
  }
  rpc(fn: string, args: any = {}) {
    this.rpcCalls.push({ fn, args });
    return new RpcCall(() => (this.rpcOverrides[fn] ?? ((a: any) => this.defaultRpc(fn, a)))(args));
  }
  calls(fn: string) {
    return this.rpcCalls.filter((c) => c.fn === fn).map((c) => c.args);
  }
  jobs(type?: string) {
    return this.table("jobs").filter((j) => !type || j.type === type);
  }

  /** queue a job like web_enqueue_job */
  enqueue(type: string, payload: Row, dedupe: string | null = null): Row {
    const jobs = this.table("jobs");
    if (dedupe) {
      const ex = jobs.find((j) => j.dedupe_key === dedupe);
      if (ex) return ex;
    }
    const row = this.defaults("jobs", { type, payload, hotel_id: payload.hotelId ?? null, status: "queued", attempts: 0, max_attempts: 3, dedupe_key: dedupe, not_before: this.now() });
    jobs.push(row);
    return row;
  }

  private defaultRpc(fn: string, a: any): Res {
    switch (fn) {
      case "web_enqueue_job":
        return { data: this.enqueue(a.p_type, a.p_payload, a.p_dedupe_key ?? null), error: null };
      case "web_claim_job": {
        const j = this.table("jobs").find((x) => x.status === "queued" && a.p_types.includes(x.type));
        if (!j) return { data: [], error: null };
        Object.assign(j, { status: "running", locked_by: a.p_worker, attempts: j.attempts + 1 });
        return { data: [j], error: null };
      }
      case "web_complete_job": {
        const j = this.table("jobs").find((x) => x.id === a.p_id && x.status === "running");
        if (!j) return { data: [], error: null };
        j.status = "done";
        return { data: [j], error: null };
      }
      case "web_fail_job": {
        const j = this.table("jobs").find((x) => x.id === a.p_id && x.status === "running");
        if (!j) return { data: [], error: null };
        const retry = a.p_retry && !a.p_permanent && (a.p_keep_attempt || j.attempts < j.max_attempts);
        Object.assign(j, { status: retry ? "queued" : "failed", error: a.p_error, attempts: a.p_keep_attempt ? Math.max(j.attempts - 1, 0) : j.attempts });
        return { data: [j], error: null };
      }
      case "web_touch_job":
        return { data: true, error: null };
      case "web_requeue_stale":
        return { data: 0, error: null };
      case "web_worker_heartbeat":
        return { data: { id: a.p_worker, ig_paused_until: this.igPausedUntil }, error: null };
      case "web_ig_take_budget":
        if (this.budgetLeft < (a.p_n ?? 1)) return { data: false, error: null };
        this.budgetLeft -= a.p_n ?? 1;
        return { data: true, error: null };
      case "web_ig_pause":
        this.igPausedUntil = a.p_until;
        return { data: null, error: null };
      case "web_replace_clip_reel": {
        const c = this.table("clips").find((x) => x.id === a.p_clip_id);
        if (!c) return { data: null, error: { message: "clip not found", code: "P0002" } };
        if (["pending", "needs_editing"].includes(c.qc_status)) c.qc_status = "rejected";
        const reel = this.table("reels").find((r) => r.id === c.reel_id);
        if (reel) Object.assign(reel, { discarded: true, discard_reason: a.p_reason });
        const nxt = this.table("reels").find((r) => r.hotel_id === c.hotel_id && r.scout_category === c.category && !r.picked && !r.discarded);
        if (!nxt) return { data: null, error: null };
        nxt.picked = true;
        const base = { hotelId: c.hotel_id, reelId: nxt.id, category: c.category, slot: c.slot, version: c.version + 1 };
        const j = nxt.raw_local
          ? this.enqueue("inspect_and_cut", base, `inspect_and_cut:${nxt.id}:${c.slot}:${c.version + 1}`)
          : this.enqueue("download_reel", { ...base, igCode: nxt.ig_code }, `download_reel:${nxt.id}`);
        return { data: j.id, error: null };
      }
      default:
        return { data: null, error: { message: `fake: unknown rpc ${fn}` } };
    }
  }
}

export function seedHotel(db: FakeSupabase, patch: Row = {}): Row {
  const h = db.defaults("hotels", {
    portal_id: "H020", name: "Hotel Mi Singapore", city: "Singapore", country: "SG", ig_hint: "hotelmi", ig_handle: null, ig_account_type: null,
    coverage: null, verdict: null, status: "new", notes: null, owner_id: "user-1", ...patch,
  });
  db.table("hotels").push(h);
  return h;
}
