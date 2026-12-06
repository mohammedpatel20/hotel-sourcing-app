import { readFileSync } from "node:fs";
import path from "node:path";

// Dependency-free PostgREST helpers for integration tests (local Supabase stack required).
function envFile(): Record<string, string> {
  try {
    return Object.fromEntries(
      readFileSync(path.resolve(__dirname, "../../.env"), "utf8")
        .split("\n")
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()]),
    );
  } catch {
    return {};
  }
}
const file = envFile();
const env = (k: string, d = "") => process.env[k] ?? file[k] ?? d;

export const SUPABASE_URL = env("NEXT_PUBLIC_SUPABASE_URL", env("SUPABASE_URL", "http://127.0.0.1:55321"));
export const ANON_KEY = env("SUPABASE_ANON_KEY", env("NEXT_PUBLIC_SUPABASE_ANON_KEY"));
export const SERVICE_KEY = env("SUPABASE_SERVICE_ROLE_KEY");

export async function rest<T = unknown>(
  pathAndQuery: string,
  opts: { method?: string; body?: unknown; key?: string; token?: string } = {},
): Promise<{ status: number; data: T }> {
  const key = opts.key ?? SERVICE_KEY;
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${pathAndQuery}`, {
    method: opts.method ?? (opts.body === undefined ? "GET" : "POST"),
    headers: {
      apikey: key,
      authorization: `Bearer ${opts.token ?? key}`,
      "content-type": "application/json",
      prefer: "return=representation",
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

export const rpc = <T = unknown>(fn: string, args: object, opts: { key?: string; token?: string } = {}) =>
  rest<T>(`rpc/${fn}`, { body: args, ...opts });

export async function signIn(): Promise<{ accessToken: string; session: unknown }> {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON_KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: "admin@local.test", password: "admin12345" }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status}`);
  const session = (await res.json()) as { access_token: string };
  return { accessToken: session.access_token, session };
}

/** Cookie header value the web app (@supabase/ssr, cookie name sb-hsa-auth) accepts. */
export function sessionCookie(session: unknown): string {
  return `sb-hsa-auth=base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
}

let counter = 0;
export interface Fixture {
  hotelId: string;
  portalId: string;
  reels: { id: string; ig_code: string }[];
  cleanup: () => Promise<void>;
}

/** Hotel with `reelSpecs` reels; reels with picked=true each get a pending clip (slot per category). */
export async function makeHotel(
  reelSpecs: { category: string; picked: boolean; rank: number; raw?: boolean }[],
): Promise<Fixture & { clips: { id: string; reel_id: string; category: string; slot: number }[] }> {
  const portalId = `T${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}${counter++}`;
  const hotel = (await rest<{ id: string }[]>("hotels", { body: { portal_id: portalId, name: `Test ${portalId}`, status: "reviewing" } })).data[0]!;
  const reels = (
    await rest<{ id: string; ig_code: string; picked: boolean; scout_category: string }[]>("reels", {
      body: reelSpecs.map((r, i) => ({
        hotel_id: hotel.id, ig_code: `${portalId}r${i}`, ig_url: `https://www.instagram.com/reel/${portalId}r${i}/`,
        scout_category: r.category, picked: r.picked, pick_rank: r.rank, scout_score: 0.5,
        raw_path: r.raw ? `${portalId}/r${i}.mp4` : null,
      })),
    })
  ).data;
  const slots = new Map<string, number>();
  const clipRows = reels
    .filter((r) => r.picked)
    .map((r) => {
      const slot = (slots.get(r.scout_category) ?? 0) + 1;
      slots.set(r.scout_category, slot);
      return { hotel_id: hotel.id, reel_id: r.id, category: r.scout_category, slot, version: 1, storage_path: `${portalId}/${r.ig_code}.mp4` };
    });
  const clips = (await rest<{ id: string; reel_id: string; category: string; slot: number }[]>("clips", { body: clipRows })).data;
  return {
    hotelId: hotel.id, portalId, reels, clips,
    cleanup: async () => {
      await rest(`hotels?id=eq.${hotel.id}`, { method: "DELETE" });
    },
  };
}
