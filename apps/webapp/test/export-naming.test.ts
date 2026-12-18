import Papa from "papaparse";
import { LocalName } from "@hsa/ig-bridge";
import { describe, expect, it } from "vitest";
import { exportFileNames, exportFolderName, sanitizeName, submissionCsv } from "../src/pipeline/export-naming";

describe("export naming", () => {
  it("sanitises hotel names to bridge-safe names", () => {
    expect(sanitizeName("Hôtel Café / Paris: Été")).toBe("Hotel Cafe Paris Ete");
    expect(sanitizeName("..Evil../..name..")).toBe("Evil. .name");
    expect(sanitizeName("東京ホテル")).toBe("");
    for (const s of ["Hôtel Café / Paris", "a/../b", "Bar & Grill (Rooftop)", "x".repeat(300)]) {
      const n = sanitizeName(s);
      if (n) expect(LocalName.safeParse(`${n}_Views_01.mp4`).success).toBe(true);
    }
  });

  it("folder = '{PortalID} - {HotelName}', falls back to portal id", () => {
    expect(exportFolderName("H020", "Hotel Mi")).toBe("H020 - Hotel Mi");
    expect(exportFolderName("H020", "東京ホテル")).toBe("H020");
    expect(LocalName.safeParse(exportFolderName("H020", "Hotel Mi")).success).toBe(true);
  });

  it("numbers NN per category in priority order then slot", () => {
    const files = exportFileNames("H020", "Hotel Mi", [
      { clipId: "c4", category: "Rooms", slot: 2, localName: "c4_v1.mp4" },
      { clipId: "c1", category: "Views", slot: 3, localName: "c1_v2.mp4" },
      { clipId: "c2", category: "Views", slot: 1, localName: "c2_v1.mp4" },
      { clipId: "c3", category: "Rooms", slot: 1, localName: "c3_v1.mp4" },
    ]);
    expect(files.map((f) => [f.clipId, f.from, f.to])).toEqual([
      ["c2", "c2_v1.mp4", "Hotel Mi_Views_01.mp4"],
      ["c1", "c1_v2.mp4", "Hotel Mi_Views_02.mp4"],
      ["c3", "c3_v1.mp4", "Hotel Mi_Rooms_01.mp4"],
      ["c4", "c4_v1.mp4", "Hotel Mi_Rooms_02.mp4"],
    ]);
  });

  it("submission.csv: one row per clip with its own reel URL, category, checks, rating and notes", () => {
    const csv = submissionCsv({ portalId: "H020", name: 'Hotel, "Mi"', city: "Singapore", country: null }, [
      { file: "Hotel Mi_Views_01.mp4", reelUrl: "https://www.instagram.com/reel/A/", category: "Views", checks: ["right_hotel", "ig_handle", "video_match"], rating: 5, notes: "great, \"sunset\"" },
      { file: "Hotel Mi_Rooms_01.mp4", reelUrl: null, category: "Rooms", checks: ["right_hotel"], rating: null, notes: null },
    ], new Date("2026-12-07T10:00:00Z"));
    const rows = Papa.parse<string[]>(csv, { skipEmptyLines: true }).data;
    expect(rows).toEqual([
      ["hotel_id", "hotel_name", "city", "country", "file_name", "reel_url", "category", "right_hotel", "ig_handle", "video_match", "rating", "notes", "exported_at"],
      ["H020", 'Hotel, "Mi"', "Singapore", "", "Hotel Mi_Views_01.mp4", "https://www.instagram.com/reel/A/", "Views & Vantage Points", "yes", "yes", "yes", "5", 'great, "sunset"', "2026-12-07T10:00:00.000Z"],
      ["H020", 'Hotel, "Mi"', "Singapore", "", "Hotel Mi_Rooms_01.mp4", "", "Rooms & Suites", "yes", "no", "no", "", "", "2026-12-07T10:00:00.000Z"],
    ]);
    expect(csv.endsWith("\n")).toBe(true);
  });
});
