import { google } from "googleapis";
import type { Exporter, ExportInput, ExportResult } from "../exporter";
import { getGoogleAuth } from "../google/auth";
import { ensureFolder, folderUrl, shareAnyoneReader, uploadFile, type DriveCtx } from "../google/drive";
import { upsertHotelRow, type SheetCtx } from "../google/sheets";

/** Uploads approved clips to a per-hotel folder in the Shared Drive and upserts one row per hotel in the Sheet. Idempotent. */
export class GoogleExporter implements Exporter {
  readonly target = "google" as const;
  constructor(private readonly driveCtx: DriveCtx, private readonly sheetCtx: SheetCtx) {}

  static fromEnv(): GoogleExporter {
    const sharedDriveId = process.env.GOOGLE_SHARED_DRIVE_ID;
    const sheetId = process.env.GOOGLE_SHEET_ID;
    if (!sharedDriveId || !sheetId) throw new Error("GOOGLE_SHARED_DRIVE_ID and GOOGLE_SHEET_ID are required");
    const auth = getGoogleAuth();
    return new GoogleExporter(
      { drive: google.drive({ version: "v3", auth }), sharedDriveId },
      { sheets: google.sheets({ version: "v4", auth }), sheetId },
    );
  }

  async exportHotel(input: ExportInput): Promise<ExportResult> {
    const folderId = await ensureFolder(this.driveCtx, input.hotel.portalId);
    await shareAnyoneReader(this.driveCtx, folderId);
    const files: ExportResult["files"] = [];
    for (const clip of input.clips) {
      const up = await uploadFile(this.driveCtx, folderId, clip.fileName, await input.readClip(clip.storagePath));
      await shareAnyoneReader(this.driveCtx, up.id);
      files.push({ clipId: clip.clipId, url: up.url });
    }
    const url = folderUrl(folderId);
    const sheetRowRef = await upsertHotelRow(this.sheetCtx, input.hotel.portalId, [
      input.hotel.name,
      input.hotel.city ?? "",
      input.hotel.country ?? "",
      [...new Set(input.clips.map((c) => c.igUrl))].join("\n"),
      url,
      files.map((f) => f.url).join("\n"),
      new Date().toISOString(),
    ]);
    return { folderUrl: url, files, sheetRowRef };
  }
}
