import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ExportInput } from "../src/exporter";
import { GoogleExporter } from "../src/exporters/google";
import { LocalExporter } from "../src/exporters/local";

const mkInput = (names: string[] = ["H1_Views_1.mp4", "H1_Rooms_1.mp4"]): ExportInput => ({
  hotel: { id: "id1", portalId: "H1", name: 'Hotel "One", Inc', city: "Paris", country: "FR" },
  clips: names.map((fileName, i) => ({
    clipId: `c${i}`, category: fileName.split("_")[1] as "Views", slot: 1, fileName, storagePath: `H1/${fileName}`,
    igUrl: `https://instagram.com/reel/x${i}/`, durationS: 10, rating: 5,
  })),
  readClip: async (p) => Buffer.from(`bytes:${p}`),
});

describe("LocalExporter", () => {
  it("copies clips, writes csv, is idempotent and replaces the hotel row", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hsa-exp-"));
    const ex = new LocalExporter(dir);
    const r1 = await ex.exportHotel(mkInput());
    expect(r1.files).toHaveLength(2);
    expect(r1.sheetRowRef).toBe("submission.csv#2");
    await ex.exportHotel({ ...mkInput(["H1_Views_1.mp4"]), hotel: { ...mkInput().hotel, portalId: "H1" } });
    expect((await readdir(path.join(dir, "H1"))).sort()).toEqual(["H1_Views_1.mp4"]);
    const other = mkInput();
    other.hotel.portalId = "H2";
    expect((await ex.exportHotel(other)).sheetRowRef).toBe("submission.csv#3");
    const csv = (await readFile(path.join(dir, "submission.csv"), "utf8")).trim().split("\n");
    expect(csv).toHaveLength(3);
    expect(csv[0]).toContain("hotel_id,hotel_name");
    expect(csv[1]).toContain('"Hotel ""One"", Inc"');
    expect(await readFile(path.join(dir, "H1", "H1_Views_1.mp4"), "utf8")).toBe("bytes:H1/H1_Views_1.mp4");
  });
});

function fakeGoogle(existingRows: string[][] = []) {
  const files = { list: vi.fn().mockResolvedValue({ data: { files: [] } }), create: vi.fn(), update: vi.fn() };
  let n = 0;
  files.create.mockImplementation(async () => ({ data: { id: `id${++n}`, webViewLink: `https://drive/f${n}` } }));
  const permissions = { list: vi.fn().mockResolvedValue({ data: { permissions: [] } }), create: vi.fn().mockResolvedValue({}) };
  const values = {
    get: vi.fn().mockResolvedValue({ data: { values: existingRows.map((r) => [r[0]]) } }),
    append: vi.fn().mockResolvedValue({ data: { updates: { updatedRange: "Sheet1!A3:H3" } } }),
    update: vi.fn().mockResolvedValue({}),
  };
  const ex = new GoogleExporter(
    { drive: { files, permissions } as never, sharedDriveId: "SD" },
    { sheets: { spreadsheets: { values } } as never, sheetId: "SH" },
  );
  return { ex, files, permissions, values };
}

describe("GoogleExporter (mocked googleapis)", () => {
  it("creates folder, uploads with supportsAllDrives, shares, appends sheet row", async () => {
    const { ex, files, permissions, values } = fakeGoogle([["hotel_id"]]);
    const r = await ex.exportHotel(mkInput());
    expect(r.files).toHaveLength(2);
    expect(r.folderUrl).toBe("https://drive.google.com/drive/folders/id1");
    for (const call of [...files.list.mock.calls, ...files.create.mock.calls]) expect(call[0].supportsAllDrives ?? call[0].includeItemsFromAllDrives).toBe(true);
    expect(files.create.mock.calls[0]![0].requestBody.parents).toEqual(["SD"]);
    expect(permissions.create).toHaveBeenCalledTimes(3);
    expect(permissions.create.mock.calls[0]![0].requestBody).toEqual({ type: "anyone", role: "reader" });
    expect(values.append).toHaveBeenCalledTimes(1);
    expect(values.update).not.toHaveBeenCalled();
    expect(r.sheetRowRef).toBe("Sheet1!A3:H3");
  });

  it("updates existing row and existing files", async () => {
    const { ex, files, values } = fakeGoogle([["hotel_id"], ["H1"]]);
    files.list.mockResolvedValue({ data: { files: [{ id: "existing" }] } });
    files.update.mockResolvedValue({ data: { id: "existing", webViewLink: "https://drive/e" } });
    const r = await ex.exportHotel(mkInput(["H1_Views_1.mp4"]));
    expect(files.create).not.toHaveBeenCalled();
    expect(files.update).toHaveBeenCalledTimes(1);
    expect(values.update).toHaveBeenCalledTimes(1);
    expect(values.update.mock.calls[0]![0].range).toBe("A2");
    expect(r.sheetRowRef).toBe("A2");
  });
});
