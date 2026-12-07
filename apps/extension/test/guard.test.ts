import { BridgeError, BridgeRequest } from "@hsa/ig-bridge";
import { describe, expect, it } from "vitest";
import { isAllowedOrigin } from "../src/config";
import { BridgeFailure, toBridgeError } from "../src/errors";
import { jitterGapMs } from "../src/ig/controller";
import { redact } from "../src/log";

describe("origin allow-list", () => {
  it("accepts only exact allowed origins", () => {
    expect(isAllowedOrigin("http://localhost:3200")).toBe(true);
    expect(isAllowedOrigin("http://localhost:3201")).toBe(true);
    expect(isAllowedOrigin("http://localhost:3200/")).toBe(false);
    expect(isAllowedOrigin("https://evil.github.io")).toBe(false);
    expect(isAllowedOrigin(undefined)).toBe(false);
    expect(isAllowedOrigin("https://team.github.io", ["https://team.github.io"])).toBe(true);
  });
});

describe("request validation (contract)", () => {
  it("rejects malformed requests", () => {
    expect(BridgeRequest.safeParse({ kind: "clip.read", hotelId: "x", localName: "../a", offset: 0, length: 1 }).success).toBe(false);
    expect(BridgeRequest.safeParse({ kind: "nope" }).success).toBe(false);
    expect(BridgeRequest.safeParse({ kind: "hello", appVersion: "0.1.0" }).success).toBe(true);
  });
});

describe("error mapping", () => {
  it("produces contract-valid BridgeErrors", () => {
    const cases: unknown[] = [
      new BridgeFailure("IG_CHALLENGE", "checkpoint"),
      new BridgeFailure("IG_NOT_FOUND", "covers", { retryable: true, retryAfterS: 60 }),
      Object.assign(new Error("denied"), { name: "NotAllowedError" }),
      Object.assign(new Error("codec"), { name: "NotSupportedError" }),
      new Error("boom"),
      "string thrown",
    ];
    const out = cases.map(toBridgeError);
    for (const e of out) expect(BridgeError.safeParse(e).success).toBe(true);
    expect(out.map((e) => e.code)).toEqual(["IG_CHALLENGE", "IG_NOT_FOUND", "NO_FOLDER", "MEDIA_UNSUPPORTED", "INTERNAL", "INTERNAL"]);
    expect(out[0]).toMatchObject({ retryable: true, retryAfterS: 10800 });
    expect(out[1]).toMatchObject({ retryable: true, retryAfterS: 60 });
  });
});

describe("pace + logging", () => {
  it("jitter stays within 3-6 s", () => {
    expect(jitterGapMs(() => 0)).toBe(3000);
    expect(jitterGapMs(() => 0.999)).toBeLessThan(6000);
  });
  it("redacts session material", () => {
    const r = redact({ cookie: "a", csrfToken: "b", inputTokens: 5, url: "https://x/?a=1", note: "sessionid=abc; csrftoken=def" }) as Record<string, unknown>;
    expect(r).toMatchObject({ cookie: "[redacted]", csrfToken: "[redacted]", inputTokens: 5, url: "https://x/?a=1" });
    expect(r.note).toBe("sessionid=[redacted]; csrftoken=[redacted]");
  });
});

describe("media errors", () => {
  it("maps MediaError codes", () => {
    const me = (code: string) => Object.assign(new Error("media-web: x"), { name: "MediaError", code });
    expect(toBridgeError(me("bad_segments")).code).toBe("BAD_REQUEST");
    expect(toBridgeError(me("no_encoder")).code).toBe("MEDIA_UNSUPPORTED");
    expect(toBridgeError(me("decode")).code).toBe("MEDIA_UNSUPPORTED");
  });
});
