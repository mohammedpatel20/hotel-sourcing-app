import type { CategorySlug } from "./rules";

export interface ExportClip {
  clipId: string;
  category: CategorySlug;
  slot: number;
  fileName: string; // clipFileName(portalId, category, slot)
  storagePath: string; // object path in bucket `clips`
  igUrl: string; // source reel
  durationS: number | null;
  rating: number | null;
}

export interface ExportInput {
  hotel: { id: string; portalId: string; name: string; city: string | null; country: string | null };
  clips: ExportClip[]; // approved, current version only
  /** Reads the clip bytes (from Storage); injected so exporters stay storage-agnostic. */
  readClip: (storagePath: string) => Promise<Buffer>;
}

export interface ExportResult {
  folderUrl: string; // file:// path (local) or Drive folder URL (google)
  files: { clipId: string; url: string }[];
  sheetRowRef?: string; // local: "submission.csv#<row>", google: A1 range of the appended row
}

/** Implementations: exporters/local.ts (EXPORT_TARGET=local), google/ (EXPORT_TARGET=google). Must be idempotent per hotel. */
export interface Exporter {
  readonly target: "local" | "google";
  exportHotel(input: ExportInput): Promise<ExportResult>;
}
