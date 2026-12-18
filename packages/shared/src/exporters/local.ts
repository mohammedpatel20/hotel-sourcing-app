import { mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Papa from "papaparse";
import type { Exporter, ExportInput, ExportResult } from "../exporter";

export const SUBMISSION_HEADER = ["hotel_id", "hotel_name", "city", "country", "ig_links", "file_paths", "exported_at"] as const;

/** Copies approved clips to EXPORT_DIR/{portalId}/ and keeps one row per hotel in EXPORT_DIR/submission.csv. Idempotent. */
export class LocalExporter implements Exporter {
  readonly target = "local" as const;
  constructor(private readonly exportDir: string = process.env.EXPORT_DIR ?? "./exports") {}

  async exportHotel(input: ExportInput): Promise<ExportResult> {
    const root = path.resolve(this.exportDir);
    const dir = path.join(root, input.hotel.portalId);
    await mkdir(dir, { recursive: true });

    const files: ExportResult["files"] = [];
    const paths: string[] = [];
    for (const clip of input.clips) {
      const target = path.join(dir, clip.fileName);
      await writeFile(target, await input.readClip(clip.storagePath));
      files.push({ clipId: clip.clipId, url: pathToFileURL(target).href });
      paths.push(target);
    }
    // Drop files of replaced/unapproved clips so the folder mirrors the approved set.
    const keep = new Set(input.clips.map((c) => c.fileName));
    for (const f of await readdir(dir)) {
      if (f.endsWith(".mp4") && !keep.has(f)) await unlink(path.join(dir, f));
    }

    const row = [
      input.hotel.portalId,
      input.hotel.name,
      input.hotel.city ?? "",
      input.hotel.country ?? "",
      [...new Set(input.clips.map((c) => c.igUrl))].join(";"),
      paths.join(";"),
      new Date().toISOString(),
    ];
    const csvPath = path.join(root, "submission.csv");
    let rows: string[][] = [];
    try {
      rows = (Papa.parse<string[]>(await readFile(csvPath, "utf8"), { skipEmptyLines: true }).data).slice(1);
    } catch {
      /* no file yet */
    }
    let idx = rows.findIndex((r) => r[0] === input.hotel.portalId);
    if (idx >= 0) rows[idx] = row;
    else {
      rows.push(row);
      idx = rows.length - 1;
    }
    const tmp = `${csvPath}.tmp`;
    await writeFile(tmp, Papa.unparse([[...SUBMISSION_HEADER], ...rows], { newline: "\n" }) + "\n");
    await rename(tmp, csvPath);

    return { folderUrl: pathToFileURL(dir).href, files, sheetRowRef: `submission.csv#${idx + 2}` };
  }
}
