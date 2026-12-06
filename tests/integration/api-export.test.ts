import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClient } from "../../packages/shared/node_modules/@supabase/supabase-js";
import { afterAll, describe, expect, it } from "vitest";
import { handleExportHotel } from "../../apps/worker/src/handlers/export_hotel";
import { createLogger } from "../../packages/shared/src/logger";
import { makeHotel, rest, SERVICE_KEY, sessionCookie, signIn, SUPABASE_URL, type Fixture } from "./helpers";

const BASE = process.env.API_BASE ?? "http://localhost:3190";
const fixtures: Fixture[] = [];
afterAll(async () => {
  while (fixtures.length) await fixtures.pop()!.cleanup();
});

describe("export_hotel handler + signed clip url", () => {
  it("exports approved clips locally and marks the hotel exported", async () => {
    const h = await makeHotel([{ category: "Views", picked: true, rank: 1 }, { category: "Rooms", picked: true, rank: 1 }]);
    fixtures.push(h);
    const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    for (const c of h.clips) {
      const p = `${h.portalId}/file_${c.category}.mp4`;
      const up = await db.storage.from("clips").upload(p, Buffer.from(`video-${c.category}`), { contentType: "video/mp4", upsert: true });
      expect(up.error).toBeNull();
      await rest(`clips?id=eq.${c.id}`, { method: "PATCH", body: { storage_path: p, qc_status: "approved" } });
    }
    // signed url through the API
    const cookie = sessionCookie((await signIn()).session);
    const r = await fetch(`${BASE}/api/clips/${h.clips[0]!.id}/url`, { headers: { cookie } });
    expect(r.status).toBe(200);
    const { url } = (await r.json()) as { url: string };
    expect((await fetch(url)).status).toBe(200);

    const dir = await mkdtemp(path.join(tmpdir(), "hsa-export-"));
    process.env.EXPORT_DIR = dir;
    process.env.EXPORT_TARGET = "local";
    const emitted: string[] = [];
    await handleExportHotel(
      { id: "j", type: "export_hotel", runner: "cloud", payload: { hotelId: h.hotelId }, hotelId: h.hotelId, attempts: 1, maxAttempts: 3 },
      { supabase: db as never, log: createLogger("test"), workerId: "t", emit: async (k) => void emitted.push(k) },
    );
    expect(emitted).toEqual(["hotel_exported"]);
    expect(await readFile(path.join(dir, h.portalId, `${h.portalId}_Views_1.mp4`), "utf8")).toBe("video-Views");
    expect(await readFile(path.join(dir, "submission.csv"), "utf8")).toContain(h.portalId);
    const hotel = (await rest<{ status: string }[]>(`hotels?id=eq.${h.hotelId}`)).data[0]!;
    expect(hotel.status).toBe("exported");
    const clip = (await rest<{ drive_url: string }[]>(`clips?id=eq.${h.clips[0]!.id}`)).data[0]!;
    expect(clip.drive_url).toMatch(/^file:\/\//);
    await db.storage.from("clips").remove(h.clips.map((c) => `${h.portalId}/file_${c.category}.mp4`));
  });
});
