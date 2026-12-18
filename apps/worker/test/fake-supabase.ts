import { randomUUID } from "node:crypto";
import type { Db } from "@hsa/shared/jobs";

// Minimal in-memory Supabase fake: from().select/insert/update + eq/order/maybeSingle/single, rpc(), storage.
// Supports only what the worker handlers use.

type Row = Record<string, any>;

export interface Fake {
  db: Db;
  tables: Record<string, Row[]>;
  files: Map<string, Buffer>; // "bucket/path"
  rpcs: { name: string; args: any }[];
  rpcImpl: Record<string, (args: any) => any>;
  uniques: Record<string, string[]>;
}

class Query {
  private filters: [string, unknown][] = [];
  private op: "select" | "insert" | "update" = "select";
  private payload: Row | null = null;
  private orderBy: { col: string; asc: boolean } | null = null;
  constructor(private fake: Fake, private table: string) {}

  select() {
    return this;
  }
  insert(row: Row) {
    this.op = "insert";
    this.payload = row;
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.payload = patch;
    return this;
  }
  eq(col: string, v: unknown) {
    this.filters.push([col, v]);
    return this;
  }
  order(col: string, o: { ascending?: boolean } = {}) {
    this.orderBy = { col, asc: o.ascending !== false };
    return this;
  }
  private rows(): Row[] {
    return (this.fake.tables[this.table] ??= []);
  }
  private matching(): Row[] {
    let r = this.rows().filter((row) => this.filters.every(([c, v]) => row[c] === v));
    if (this.orderBy) {
      const { col, asc } = this.orderBy;
      r = [...r].sort((a, b) => (a[col] > b[col] ? 1 : a[col] < b[col] ? -1 : 0) * (asc ? 1 : -1));
    }
    return r;
  }
  private exec(): { data: any; error: any } {
    if (this.op === "insert") {
      const row: Row = { id: randomUUID(), created_at: new Date().toISOString(), ...this.payload };
      const uniq = this.fake.uniques[this.table];
      if (uniq && this.rows().some((r) => uniq.every((c) => r[c] === row[c]))) {
        return { data: null, error: { message: "duplicate key", code: "23505" } };
      }
      this.rows().push(row);
      return { data: [row], error: null };
    }
    if (this.op === "update") {
      const m = this.matching();
      for (const r of m) Object.assign(r, this.payload);
      return { data: m, error: null };
    }
    return { data: this.matching(), error: null };
  }
  async maybeSingle() {
    const r = this.exec();
    return r.error ? r : { data: r.data[0] ?? null, error: null };
  }
  async single() {
    const r = this.exec();
    if (r.error) return r;
    return r.data.length === 1 ? { data: r.data[0], error: null } : { data: null, error: { message: `expected 1 row, got ${r.data.length}` } };
  }
  then<T>(resolve: (v: { data: any; error: any }) => T, reject?: (e: unknown) => T) {
    try {
      return Promise.resolve(resolve(this.exec()));
    } catch (e) {
      return reject ? Promise.resolve(reject(e)) : Promise.reject(e);
    }
  }
}

export function createFake(tables: Record<string, Row[]> = {}): Fake {
  const fake: Fake = {
    tables,
    files: new Map(),
    rpcs: [],
    rpcImpl: {},
    uniques: { clips: ["hotel_id", "category", "slot", "version"] },
    db: undefined as unknown as Db,
  };
  const db = {
    from: (t: string) => new Query(fake, t),
    rpc: async (name: string, args: any) => {
      fake.rpcs.push({ name, args });
      const impl = fake.rpcImpl[name];
      return { data: impl ? impl(args) : { id: randomUUID() }, error: null };
    },
    storage: {
      from: (bucket: string) => ({
        download: async (path: string) => {
          const b = fake.files.get(`${bucket}/${path}`);
          return b ? { data: new Blob([new Uint8Array(b)]), error: null } : { data: null, error: { message: "Object not found" } };
        },
        upload: async (path: string, body: Buffer) => {
          fake.files.set(`${bucket}/${path}`, Buffer.from(body));
          return { data: { path }, error: null };
        },
      }),
    },
  };
  fake.db = db as unknown as Db;
  return fake;
}

export function fakeCtx(fake: Fake) {
  const events: { kind: string; data?: object }[] = [];
  const noop = () => {};
  const log: any = { info: noop, warn: noop, error: noop, debug: noop, child: () => log };
  return { ctx: { supabase: fake.db, log, workerId: "test", emit: async (kind: string, data?: object) => void events.push({ kind, data }) }, events };
}

export function job<T>(type: string, payload: T) {
  return { id: randomUUID(), type, runner: "cloud" as const, payload, hotelId: (payload as any).hotelId ?? null, attempts: 1, maxAttempts: 3 } as any;
}
