// IG runner job handlers: list_reels, download_reel (runner 'local').
import { mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RetryableError, FatalError, type Db, type JobHandler } from "@hsa/shared/jobs";
import type { InstagramSource, ReelListing } from "@hsa/shared/instagram";
import { enqueueArgs, storagePath, type HotelStatus } from "@hsa/shared";

export interface HandlerDeps {
  /** Throttled source (IgThrottle.wrap) so every IG call is paced, budgeted and breaker-protected. */
  source: InstagramSource;
  workDir?: string;
}

async function portalIdOf(db: Db, hotelId: string): Promise<string> {
  const { data, error } = await db.from("hotels").select("portal_id").eq("id", hotelId).maybeSingle();
  if (error) throw new RetryableError(`hotel read failed: ${error.message}`);
  if (!data) throw new FatalError(`hotel ${hotelId} not found`);
  return data.portal_id;
}

async function setHotelStatus(db: Db, hotelId: string, status: HotelStatus, from: HotelStatus[]) {
  const { error } = await db.from("hotels").update({ status }).eq("id", hotelId).in("status", from);
  if (error) throw new RetryableError(`hotel status update failed: ${error.message}`);
}

/** Cover bytes from a file:// (fixture) or https:// (IG CDN, no cookies) URL. */
async function fetchCover(url: string): Promise<Buffer> {
  if (url.startsWith("file://")) return readFile(fileURLToPath(url));
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`cover HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function enqueue(db: Db, spec: Parameters<typeof enqueueArgs>[0]) {
  const { data, error } = await db.rpc("enqueue_job", enqueueArgs(spec) as never);
  if (error) throw new RetryableError(`enqueue ${spec.type} failed: ${error.message}`);
  return data as { id: string; status: string } | null;
}

export function makeHandlers(deps: HandlerDeps) {
  const workDir = deps.workDir ?? join(tmpdir(), "hsa-ig-runner");

  const listReels: JobHandler<"list_reels"> = async (job, ctx) => {
    const { hotelId, handle, limit } = job.payload;
    const db = ctx.supabase;
    const portalId = await portalIdOf(db, hotelId);
    await setHotelStatus(db, hotelId, "listing", ["new", "finding", "listing"]);
    const reels: ReelListing[] = await deps.source.listReels(handle, limit);
    ctx.log.info({ handle, count: reels.length }, "reels listed");

    const rows = reels.map((r) => ({
      hotel_id: hotelId,
      ig_code: r.code,
      ig_url: r.url,
      cover_url: r.coverUrl && /^https?:/.test(r.coverUrl) ? r.coverUrl : null,
      caption: r.caption,
      duration_s: r.durationS,
      taken_at: r.takenAt,
    }));
    if (rows.length) {
      const { error } = await db.from("reels").upsert(rows, { onConflict: "hotel_id,ig_code" });
      if (error) throw new RetryableError(`reels upsert failed: ${error.message}`);
    }

    let covers = 0;
    for (const r of reels) {
      if (!r.coverUrl) continue;
      try {
        const path = storagePath.cover(portalId, r.code);
        const bytes = await fetchCover(r.coverUrl);
        const up = await db.storage.from("frames").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
        if (up.error) throw up.error;
        const { error } = await db.from("reels").update({ cover_path: path }).eq("hotel_id", hotelId).eq("ig_code", r.code);
        if (error) throw error;
        covers++;
      } catch (err) {
        ctx.log.warn({ err, code: r.code }, "cover upload failed (continuing)");
      }
    }

    const next = await enqueue(db, { type: "scout_reels", payload: { hotelId } });
    await setHotelStatus(db, hotelId, "scouting", ["new", "finding", "listing"]);
    await ctx.emit("reels_listed", { handle, reels: reels.length, covers, scoutJobId: next?.id ?? null });
    ctx.log.info({ reels: reels.length, covers, scoutJobId: next?.id }, "list_reels stored, scout enqueued");
  };

  const downloadReel: JobHandler<"download_reel"> = async (job, ctx) => {
    const { hotelId, reelId, igCode, category, slot, version } = job.payload;
    const db = ctx.supabase;
    const portalId = await portalIdOf(db, hotelId);
    await mkdir(workDir, { recursive: true });
    const tmp = join(workDir, `${job.id}_${igCode}.mp4`);
    try {
      const t0 = performance.now();
      const dl = await deps.source.downloadReel(igCode, tmp);
      ctx.log.info({ igCode, width: dl.width, height: dl.height, durationS: dl.durationS, durationMs: Math.round(performance.now() - t0) }, "reel downloaded");
      const path = storagePath.raw(portalId, igCode);
      const up = await db.storage.from("raw").upload(path, await readFile(tmp), { contentType: "video/mp4", upsert: true });
      if (up.error) throw new RetryableError(`raw upload failed: ${up.error.message}`);
      const { error } = await db
        .from("reels")
        .update({
          raw_path: path,
          downloaded_at: new Date().toISOString(),
          width: dl.width,
          height: dl.height,
          duration_s: dl.durationS,
        })
        .eq("id", reelId);
      if (error) throw new RetryableError(`reel update failed: ${error.message}`);
      const next = await enqueue(db, { type: "inspect_and_cut", payload: { hotelId, reelId, category, slot, version } });
      await ctx.emit("reel_downloaded", { igCode, rawPath: path, width: dl.width, height: dl.height, durationS: dl.durationS, inspectJobId: next?.id ?? null });
    } finally {
      await rm(tmp, { force: true });
    }
  };

  return { list_reels: listReels, download_reel: downloadReel };
}
