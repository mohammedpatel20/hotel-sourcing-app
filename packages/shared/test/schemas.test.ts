import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ClipRow, EventRow, FinderOutput, HotelRow, ImportRequest, InspectorOutput, JobRow, JobSpec, QcActionInput,
  ReelRow, ReviserOutput, RunnerRow, ScoutOutput, checkCuts, enqueueArgs, jobDedupeKey, parseJob,
} from "../src/schemas/index";

const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fx = (name: string): unknown => JSON.parse(readFileSync(join(dir, name), "utf8"));

describe("table rows (real PostgREST output)", () => {
  it.each([
    ["row.hotel.json", HotelRow], ["row.reel.json", ReelRow], ["row.clip.json", ClipRow],
    ["row.job.json", JobRow], ["row.runner.json", RunnerRow], ["row.event.json", EventRow],
  ] as const)("%s round-trips", (file, schema) => {
    const v = fx(file);
    expect(schema.parse(v)).toEqual(v);
  });
  it("rejects bad enum", () => {
    expect(HotelRow.safeParse({ ...(fx("row.hotel.json") as object), status: "nope" }).success).toBe(false);
  });
});

describe("agent outputs", () => {
  it.each([
    ["agent.finder.json", FinderOutput], ["agent.scout.json", ScoutOutput],
    ["agent.inspector.json", InspectorOutput], ["agent.reviser.json", ReviserOutput],
  ] as const)("%s round-trips", (file, schema) => {
    const v = fx(file);
    expect(schema.parse(v)).toEqual(v);
  });
  it("rejects extra keys (strict JSON)", () => {
    expect(FinderOutput.safeParse({ ...(fx("agent.finder.json") as object), note: "x" }).success).toBe(false);
  });
  it("finder: handle null iff none", () => {
    expect(FinderOutput.safeParse({ handle: null, accountType: "none", confidence: 0.8, evidence: "" }).success).toBe(true);
    expect(FinderOutput.safeParse({ handle: null, accountType: "hotel", confidence: 0.8, evidence: "" }).success).toBe(false);
  });
  it("inspector: max 2 segments, ordered, keep=false => no cuts", () => {
    const seg = (start: number, end: number) => ({ start, end });
    const base = { keep: true, category: "Views", issues: [] };
    expect(InspectorOutput.safeParse({ ...base, cuts: [seg(0, 2), seg(3, 5), seg(6, 8)] }).success).toBe(false);
    expect(InspectorOutput.safeParse({ ...base, cuts: [seg(3, 5), seg(0, 2)] }).success).toBe(false);
    expect(InspectorOutput.safeParse({ ...base, cuts: [] }).success).toBe(false);
    expect(InspectorOutput.safeParse({ keep: false, category: null, cuts: [], issues: ["dark"] }).success).toBe(true);
    expect(InspectorOutput.safeParse({ keep: false, category: null, cuts: [], issues: ["not_a_code"] }).success).toBe(false);
  });
  it("checkCuts", () => {
    expect(checkCuts([{ start: 0, end: 10 }], 12)).toEqual([]);
    expect(checkCuts([{ start: 0, end: 31 }], 40)).toHaveLength(1);
    expect(checkCuts([{ start: 0, end: 13 }], 12)).toHaveLength(1);
  });
});

describe("jobs", () => {
  const specs = fx("job.specs.json") as unknown[];
  it("every job type has a fixture and round-trips", () => {
    const parsed = specs.map((s) => JobSpec.parse(s));
    expect(parsed).toEqual(specs);
    expect(new Set(parsed.map((p) => p.type)).size).toBe(7);
  });
  it("parseJob rejects payload of wrong type", () => {
    expect(() => parseJob({ type: "list_reels", payload: { hotelId: "db6c01d7-ca11-4613-96f5-0331999c4295" } })).toThrow();
  });
  it("enqueueArgs sets runner and dedupe key", () => {
    const a = enqueueArgs(JobSpec.parse(specs[3]));
    expect(a.p_runner).toBe("local");
    expect(a.p_dedupe_key).toBe("download_reel:4e569ba5-ccf0-4414-97d4-55d25daf14dd");
    expect(jobDedupeKey(JobSpec.parse(specs[6]))).toBeNull();
  });
});

describe("api inputs", () => {
  it("qc actions", () => {
    for (const v of fx("api.qc.json") as unknown[]) expect(QcActionInput.parse(v)).toEqual(v);
    const id = "0d38493a-1243-49c5-aa00-aade781ab970";
    expect(QcActionInput.safeParse({ clipId: id, action: "reject" }).success).toBe(false);
    expect(QcActionInput.safeParse({ clipId: id, action: "needs_editing", remark: "  " }).success).toBe(false);
    expect(QcActionInput.safeParse({ clipId: id, action: "approve", rating: 6 }).success).toBe(false);
  });
  it("import rows normalise blanks to null", () => {
    const r = ImportRequest.parse(fx("api.import.json"));
    expect("rows" in r && r.rows[1]).toMatchObject({ hotel_id: "H009", city: null, ig_hint: "@centarakorat" });
    expect(r.start).toBe(true);
    expect(ImportRequest.safeParse({ csv: "" }).success).toBe(false);
  });
});
