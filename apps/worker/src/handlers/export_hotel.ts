import { clipFileName, type ExportClip } from "@hsa/shared";
import { getExporter } from "@hsa/shared/exporters";
import { FatalError, RetryableError, type JobHandler } from "@hsa/shared/jobs";

export const handleExportHotel: JobHandler<"export_hotel"> = async (job, ctx) => {
  const { supabase: db, log } = ctx;
  const started = Date.now();
  const { hotelId } = job.payload;

  const { data: hotel, error: hErr } = await db.from("hotels").select("*").eq("id", hotelId).maybeSingle();
  if (hErr) throw new RetryableError(`load hotel: ${hErr.message}`);
  if (!hotel) throw new FatalError(`hotel ${hotelId} not found`);

  const { data: clips, error: cErr } = await db
    .from("clips_current")
    .select("*")
    .eq("hotel_id", hotelId)
    .eq("qc_status", "approved")
    .not("storage_path", "is", null)
    .order("category")
    .order("slot");
  if (cErr) throw new RetryableError(`load clips: ${cErr.message}`);
  if (!clips?.length) throw new FatalError(`hotel ${hotel.portal_id} has no approved clips to export`);

  const reelIds = [...new Set(clips.map((c) => c.reel_id).filter((x): x is string => !!x))];
  const { data: reels, error: rErr } = await db.from("reels").select("id, ig_url").in("id", reelIds);
  if (rErr) throw new RetryableError(`load reels: ${rErr.message}`);
  const igUrl = new Map((reels ?? []).map((r) => [r.id, r.ig_url]));

  const exportClips: ExportClip[] = clips.map((c) => ({
    clipId: c.id!,
    category: c.category as ExportClip["category"],
    slot: c.slot!,
    fileName: clipFileName(hotel.portal_id, c.category as ExportClip["category"], c.slot!),
    storagePath: c.storage_path!,
    igUrl: igUrl.get(c.reel_id!) ?? "",
    durationS: c.duration_s,
    rating: c.rating,
  }));

  const target = job.payload.target ?? (process.env.EXPORT_TARGET as "local" | "google" | undefined) ?? "local";
  const exporter = getExporter(target);
  const result = await exporter.exportHotel({
    hotel: { id: hotel.id, portalId: hotel.portal_id, name: hotel.name, city: hotel.city, country: hotel.country },
    clips: exportClips,
    readClip: async (path) => {
      const { data, error } = await db.storage.from("clips").download(path);
      if (error || !data) throw new Error(`download ${path}: ${error?.message ?? "empty"}`);
      return Buffer.from(await data.arrayBuffer());
    },
  });

  for (const f of result.files) {
    const { error } = await db.from("clips").update({ drive_url: f.url }).eq("id", f.clipId);
    if (error) throw new RetryableError(`update clip drive_url: ${error.message}`);
  }
  const { error: sErr } = await db.from("hotels").update({ status: "exported" }).eq("id", hotelId);
  if (sErr) throw new RetryableError(`update hotel: ${sErr.message}`);
  await ctx.emit("hotel_exported", {
    target, folderUrl: result.folderUrl, sheetRowRef: result.sheetRowRef, clips: result.files.length,
  });
  await db.from("events").insert({
    entity: "hotel", entity_id: hotelId, hotel_id: hotelId, kind: "export_done",
    data: { target, folderUrl: result.folderUrl, sheetRowRef: result.sheetRowRef ?? null, clips: result.files.length },
  });
  log.info({ hotelId, target, clips: result.files.length, folderUrl: result.folderUrl, durationMs: Date.now() - started }, "hotel exported");
};
