import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rest, sessionCookie, signIn } from "./helpers";

// Needs the web dev server (default http://localhost:3190; set API_BASE) and local Supabase.
// Limits (apps/web/app/api/hotels/import/route.ts): body > 1.2 MB or csv > 1 MB -> 413; > 2000 rows -> 413.
const BASE = process.env.API_BASE ?? "http://localhost:3190";
const PREFIX = `QL${Date.now().toString(36)}`;
let cookie = "";

const post = async (body: unknown) => {
  const res = await fetch(`${BASE}/api/hotels/import`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  return { status: res.status, data: (await res.json()) as any };
};

beforeAll(async () => {
  cookie = sessionCookie((await signIn()).session);
});
afterAll(async () => {
  await rest(`hotels?portal_id=like.${PREFIX}*`, { method: "DELETE" });
});

describe("POST /api/hotels/import limits (413)", () => {
  it("rejects a raw body over 1.2 MB", async () => {
    const r = await post(JSON.stringify({ csv: "x".repeat(1_300_000) }));
    expect(r.status).toBe(413);
    expect(r.data.error.details).toMatchObject({ maxBytes: 1_000_000, maxRows: 2000 });
  });

  it("rejects csv over 1 MB (body under the raw cap)", async () => {
    const r = await post({ csv: "hotel_id,hotel_name\n" + `${PREFIX}a,${"n".repeat(1_000_100)}\n`, start: false });
    expect(r.status).toBe(413);
    expect(r.data.error.message).toMatch(/1 MB/);
  });

  it("rejects csv with more than 2000 rows", async () => {
    const csv = "hotel_id,hotel_name\n" + Array.from({ length: 2001 }, (_, i) => `${PREFIX}c${i},H${i}`).join("\n") + "\n";
    const r = await post({ csv, start: false });
    expect(r.status).toBe(413);
    expect(r.data.error.message).toMatch(/2000/);
  });

  it("rejects rows[] with more than 2000 entries", async () => {
    const rows = Array.from({ length: 2001 }, (_, i) => ({ hotel_id: `${PREFIX}r${i}`, hotel_name: `H${i}` }));
    const r = await post({ rows, start: false });
    expect(r.status).toBe(413);
  });

  it("nothing was inserted by the rejected requests", async () => {
    const { data } = await rest<unknown[]>(`hotels?portal_id=like.${PREFIX}*&select=id`);
    expect(data).toHaveLength(0);
  });

  it("accepts a small import under the limits", async () => {
    const r = await post({ csv: `hotel_id,hotel_name\n${PREFIX}ok1,H1\n${PREFIX}ok2,H2\n`, start: false });
    expect(r.status).toBe(201);
    expect(r.data.inserted).toBe(2);
  });
});
