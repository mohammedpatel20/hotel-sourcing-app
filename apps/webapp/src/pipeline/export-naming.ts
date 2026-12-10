// Export naming + submission.csv (pure). Plan D2: folder "{PortalID} - {HotelName}", files
// "{HotelName}_{Category}_{NN}.mp4" numbered sequentially per category (category slug, priority order), CSV header
// as the MVP LocalExporter. Names must satisfy the bridge LocalName rule: [A-Za-z0-9 ._()&'+,-], no "..", <= 180.
import Papa from "papaparse";
import { CATEGORIES, type CategorySlug } from "@hsa/shared/rules";

export const SUBMISSION_HEADER = ["hotel_id", "hotel_name", "city", "country", "ig_links", "file_paths", "exported_at"] as const;
const MAX_NAME = 80;

/** ASCII-fold, drop characters outside the LocalName set, collapse spaces/dots. "" if nothing usable is left. */
export function sanitizeName(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[\\/:|]+/g, " ")
    .replace(/[^A-Za-z0-9 ._()&'+,-]/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, MAX_NAME)
    .replace(/[.\s]+$/, ""); // again after slice: Windows rejects names ending in "." or " "
}

export function exportFolderName(portalId: string, hotelName: string): string {
  const name = sanitizeName(hotelName);
  const pid = sanitizeName(portalId) || "hotel";
  return name ? `${pid} - ${name}` : pid;
}

export interface ExportClipIn {
  clipId: string;
  category: CategorySlug;
  slot: number;
  localName: string; // clips/{hotelId}/... file name in the folder
  igUrl: string | null;
}
export interface ExportFile {
  clipId: string;
  from: string;
  to: string;
}

/** Category priority order, then slot; NN restarts at 01 per category. */
export function exportFileNames(portalId: string, hotelName: string, clips: readonly ExportClipIn[]): ExportFile[] {
  const base = sanitizeName(hotelName) || sanitizeName(portalId) || "hotel";
  const order = new Map(CATEGORIES.map((c, i) => [c.slug, i]));
  const sorted = [...clips].sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99) || a.slot - b.slot);
  const n = new Map<CategorySlug, number>();
  return sorted.map((c) => {
    const k = (n.get(c.category) ?? 0) + 1;
    n.set(c.category, k);
    return { clipId: c.clipId, from: c.localName, to: `${base}_${c.category}_${String(k).padStart(2, "0")}.mp4` };
  });
}

export interface SubmissionHotel {
  portalId: string;
  name: string;
  city: string | null;
  country: string | null;
}

/** submission.csv for one hotel (one row, MVP header). file_paths = "{folder}/{file}" joined by ";". */
export function submissionCsv(hotel: SubmissionHotel, folder: string, files: readonly ExportFile[], igUrls: readonly (string | null)[], exportedAt = new Date()): string {
  const links = [...new Set(igUrls.filter((u): u is string => !!u))].join(";");
  const row = [hotel.portalId, hotel.name, hotel.city ?? "", hotel.country ?? "", links, files.map((f) => `${folder}/${f.to}`).join(";"), exportedAt.toISOString()];
  // escapeFormulae: cells starting with = + - @ tab CR get a leading ' (CSV formula injection when opened in Excel).
  return Papa.unparse([[...SUBMISSION_HEADER], row], { newline: "\n", escapeFormulae: true }) + "\n";
}
