import { describe, expect, it } from "vitest";
import { REDACTED, redact, withTiming } from "../src/logger";
import pino from "pino";

describe("logger redaction", () => {
  it("redacts secrets, keeps token counts and dedupe keys", () => {
    const out = redact({
      headers: { authorization: "Bearer x", cookie: "sessionid=1" },
      apiKey: "sk-1", ANTHROPIC_API_KEY: "sk-2", password: "p", access_token: "t",
      inputTokens: 120, outputTokens: 30, cacheReadTokens: 900, dedupeKey: "find_account:1", hotelId: "h",
    }) as Record<string, any>;
    expect(out.headers).toEqual({ authorization: REDACTED, cookie: REDACTED });
    expect(out).toMatchObject({ apiKey: REDACTED, ANTHROPIC_API_KEY: REDACTED, password: REDACTED, access_token: REDACTED });
    expect(out).toMatchObject({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 900, dedupeKey: "find_account:1", hotelId: "h" });
  });
  it("withTiming logs durationMs and rethrows", async () => {
    const lines: any[] = [];
    const log = pino({ base: null }, { write: (s: string) => lines.push(JSON.parse(s)) });
    await expect(withTiming(log, "ok", async () => 1, { jobId: "j" })).resolves.toBe(1);
    await expect(withTiming(log, "bad", () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(lines[0]).toMatchObject({ msg: "ok", jobId: "j" });
    expect(typeof lines[0].durationMs).toBe("number");
    expect(lines[1]).toMatchObject({ msg: "bad failed", level: 50 });
  });
});

describe("createLogger end to end redaction", () => {
  it("redacts top-level, child bindings and err extras in real output", async () => {
    const { execFileSync } = await import("node:child_process");
    const code = `
      import { createLogger } from "./src/logger.ts";
      const l = createLogger("t").child({ access_token: "S1" });
      l.info({ cookie: "S2", inputTokens: 5 }, "a");
      l.warn({ err: Object.assign(new Error("b"), { config: { headers: { authorization: "S3" } } }) }, "b");`;
    const out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, LOG_PRETTY: "0" },
      encoding: "utf8",
    });
    expect(out).not.toMatch(/S1|S2|S3/);
    expect(out).toContain('"inputTokens":5');
  });
});

describe("createLogger nested children", () => {
  it("grandchild keeps parent bindings and level, and redacts", async () => {
    const { execFileSync } = await import("node:child_process");
    const code = `
      import { createLogger } from "./src/logger.ts";
      const l = createLogger("t").child({ jobId: "J1", apiKey: "S4" }, { level: "warn" }).child({ hotelId: "H1" });
      l.info("hidden");
      l.warn("shown");`;
    const out = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
      cwd: new URL("..", import.meta.url).pathname,
      env: { ...process.env, LOG_PRETTY: "0" },
      encoding: "utf8",
    });
    expect(out).toContain('"jobId":"J1"');
    expect(out).toContain('"hotelId":"H1"');
    expect(out).not.toContain("S4");
    expect(out).not.toContain("hidden");
  });
});
