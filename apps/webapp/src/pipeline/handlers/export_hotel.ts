import { SUBMIT_CHECKS, type SubmitCheck } from "@hsa/shared/rules";
import { callBridge } from "../bridge-call";
import { check, getHotel } from "../db";
import { FatalError } from "../errors";
import { exportFileNames, exportFolderName, submissionCsv, type ExportClipIn } from "../export-naming";
import { ensureClipLocal, MATERIAL_COLS, type MaterialClip } from "../materialize";
import type { JobHandler } from "../types";

type ExportClip = MaterialClip & { rating: number | null; remark: string | null; checks: SubmitCheck[] };

/** Current version per (category, slot). clips_current predates the web columns, so this reads clips directly. */
export function currentClips<T extends { category: string; slot: number; version: number }>(rows: readonly T[]): T[] {
  const best = new Map<string, T>();
  for (const r of rows) {
    const k = `${r.category}:${r.slot}`;
    const b = best.get(k);
    if (!b || r.version > b.version) best.set(k, r);
  }
  return [...best.values()];
}

/**
 * Approved current clips (re-cut on this computer first when the file is missing, e.g. after a reassign) ->
 * "{HotelName}_{Category}_{NN}.mp4" + submission.csv -> hotel.export (copies into export/{PortalID} - {HotelName}/) -> hotel.cleanupRaw -> reels.raw_local=false -> hotel status exported.
 */
export const handleExportHotel: JobHandler<"export_hotel"> = async (job, ctx) => {
  const db = ctx.supabase;
  const t0 = performance.now();
  const { hotelId } = job.payload;
  const hotel = await getHotel(db, hotelId);

  const rows = check(await db.from("clips").select(`${MATERIAL_COLS}, rating, remark, checks`).eq("hotel_id", hotelId), "load clips") as ExportClip[];
  const current = currentClips(rows).filter((c) => c.qc_status === "approved");
  if (!current.length) throw new FatalError(`hotel ${hotel.portal_id} has no approved clips to export`);
  // Every approved clip must be in this computer's folder (hotel reassigned / file deleted -> re-cut it here first).
  const approved: (ExportClip & { local_name: string })[] = [];
  for (const c of current) {
    if (await ensureClipLocal(ctx, c)) approved.push(c as ExportClip & { local_name: string });
    else ctx.log.warn({ clipId: c.id, category: c.category, slot: c.slot }, "approved clip cannot be re-created on this computer; left out of the export");
  }
  if (!approved.length) throw new FatalError(`hotel ${hotel.portal_id}: no approved clip could be made available on this computer`);

  const reelIds = [...new Set(approved.map((c) => c.reel_id))];
  const reels = check(await db.from("reels").select("id, ig_url").in("id", reelIds), "load reels") as { id: string; ig_url: string }[];
  const igUrl = new Map(reels.map((r) => [r.id, r.ig_url]));

  const clips: ExportClipIn[] = approved.map((c) => ({ clipId: c.id, category: c.category, slot: c.slot, localName: c.local_name }));
  const files = exportFileNames(hotel.portal_id, hotel.name, clips);
  const folderName = exportFolderName(hotel.portal_id, hotel.name);
  const byId = new Map(approved.map((c) => [c.id, c]));
  const unchecked = approved.filter((c) => c.checks.length < SUBMIT_CHECKS.length).length;
  if (unchecked) ctx.log.warn({ clips: unchecked }, "approved before the submission checks existed; exported with checks = no");
  const csv = submissionCsv({ portalId: hotel.portal_id, name: hotel.name, city: hotel.city, country: hotel.country }, files.map((f) => {
    const c = byId.get(f.clipId)!;
    return { file: f.to, reelUrl: igUrl.get(c.reel_id) ?? null, category: c.category, checks: c.checks, rating: c.rating, notes: c.remark };
  }));

  const res = await callBridge(ctx, { kind: "hotel.export", hotelId, folderName, files: files.map(({ from, to }) => ({ from, to })), csv });
  ctx.log.info({ folder: res.folder, written: res.written.length }, "export folder written");

  try {
    const cl = await callBridge(ctx, { kind: "hotel.cleanupRaw", hotelId });
    check(await db.from("reels").update({ raw_local: false }).eq("hotel_id", hotelId), "update reels raw_local");
    ctx.log.info({ deletedFiles: cl.deletedFiles }, "raw reels cleaned up");
  } catch (err) {
    ctx.log.warn({ err }, "raw cleanup failed (export kept)");
  }

  if (hotel.status !== "exported") {
    check(await db.from("hotels").update({ status: "exported" }).eq("id", hotelId), "update hotel");
    await ctx.emit("hotel_status", { hotelId, from: hotel.status, to: "exported" });
  }
  await ctx.emit("hotel_exported", { target: "local", folder: res.folder, clips: files.length });
  const ev = await db.from("events").insert({
    entity: "hotel", entity_id: hotelId, hotel_id: hotelId, kind: "export_done",
    data: { target: "local", folder: res.folder, files: files.map((f) => f.to), clips: files.length },
  });
  if (ev.error) ctx.log.warn({ err: ev.error }, "export_done event failed");
  ctx.log.info({ clips: files.length, folder: res.folder, durationMs: Math.round(performance.now() - t0) }, "hotel exported");
};
