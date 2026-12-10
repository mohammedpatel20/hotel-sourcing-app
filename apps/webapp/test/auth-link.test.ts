// Email-link parsing (invite/recovery) vs HashRouter routes.
import { describe, expect, it } from "vitest";
import { parseAuthLink } from "../src/lib/auth-link";

const BASE = "https://owner.github.io/repo/";

describe("parseAuthLink", () => {
  it("ignores normal app routes", () => {
    expect(parseAuthLink(BASE)).toBeNull();
    expect(parseAuthLink(`${BASE}#/`)).toBeNull();
    expect(parseAuthLink(`${BASE}#/hotels/abc?x=1`)).toBeNull();
    expect(parseAuthLink(`${BASE}#/set-password`)).toBeNull();
  });
  it("reads the implicit-flow fragment", () => {
    const p = parseAuthLink(`${BASE}#access_token=a.b.c&expires_in=3600&refresh_token=r1&token_type=bearer&type=recovery`);
    expect(p).toMatchObject({ access_token: "a.b.c", refresh_token: "r1", type: "recovery" });
  });
  it("reads token_hash and code query params", () => {
    expect(parseAuthLink(`${BASE}?token_hash=h1&type=invite#/`)).toMatchObject({ token_hash: "h1", type: "invite" });
    expect(parseAuthLink(`${BASE}?code=c1`)).toMatchObject({ code: "c1" });
  });
  it("reads error fragments (expired link)", () => {
    const p = parseAuthLink(`${BASE}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`);
    expect(p).toMatchObject({ error_code: "otp_expired", error_description: "Email link is invalid or has expired" });
  });
});
