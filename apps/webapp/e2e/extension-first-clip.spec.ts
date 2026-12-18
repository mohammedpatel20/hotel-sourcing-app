// "From nothing to a finished clip" with the real unpacked extension against a FAKE Instagram on this machine (Chrome's
// resolver maps the Instagram hosts to a local https server: no request leaves the computer). Worst case on purpose:
// every internal Instagram endpoint answers 404 and no folder is chosen. Build first: `pnpm --filter @hsa/extension build --dev`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
import { cleanup, login, RUN, service } from "./helpers";

const DIST = resolve(import.meta.dirname, "../../extension/dist");
const EXT_ID = readFileSync(resolve(import.meta.dirname, "../../extension/EXTENSION_ID"), "utf8").trim();
const MEDIA = resolve(import.meta.dirname, "../../../packages/media-web/test/fixtures/portrait_cut.mp4");
const CODES = Array.from({ length: 12 }, (_, i) => `FAKEreel${String(i).padStart(3, "0")}`);
let ctx: BrowserContext;
let server: Server;
const apiHits: string[] = [];
let loggedOut = false; // Instagram ended the session, the cookie is still there

function page(title: string, body: string) { return `<!doctype html><html class="_9dls"><head><title>${title}</title></head><body>${body}</body></html>`; }

function fakeInstagram(dir: string): Server {
  mkdirSync(dir, { recursive: true });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=fake", "-keyout", resolve(dir, "k.pem"), "-out", resolve(dir, "c.pem")], { stdio: "ignore" });
  const mp4 = readFileSync(MEDIA);
  const duration = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", MEDIA], { encoding: "utf8" }));
  const jpg = execFileSync("ffmpeg", ["-v", "error", "-i", MEDIA, "-frames:v", "1", "-vf", "scale=360:-2", "-f", "mjpeg", "-"]);
  const efg = encodeURIComponent(Buffer.from(JSON.stringify({ vencode_tag: "xpv_progressive.clips.h264_1080p", duration_s: duration, bitrate: 1 })).toString("base64"));
  return createServer({ key: readFileSync(resolve(dir, "k.pem")), cert: readFileSync(resolve(dir, "c.pem")) }, (req, res) => {
    const url = new URL(req.url!, `https://${req.headers.host}`);
    const html = (t: string, b: string, status = 200) => { res.writeHead(status, { "content-type": "text/html; charset=utf-8" }); res.end(page(t, b)); };
    if (url.hostname.endsWith("cdninstagram.com")) {
      const file = url.pathname.endsWith(".jpg") ? jpg : mp4;
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
      const from = m ? Number(m[1]) : 0;
      const to = m?.[2] ? Number(m[2]) : file.length - 1;
      res.writeHead(m ? 206 : 200, {
        "content-type": url.pathname.endsWith(".jpg") ? "image/jpeg" : "video/mp4", "access-control-allow-origin": "*", "accept-ranges": "bytes",
        "content-length": String(to - from + 1), ...(m ? { "content-range": `bytes ${from}-${to}/${file.length}` } : {}),
      });
      return void res.end(file.subarray(from, to + 1));
    }
    if (/^\/(api|web)\//.test(url.pathname)) { apiHits.push(url.pathname); res.writeHead(404, { "content-type": "text/html" }); return void res.end('<!DOCTYPE html><html class="no-js not-logged-in "><body></body></html>'); }
    if (loggedOut) return html("Instagram", '<form><input name="username"><input type="password" name="password"></form>');
    if (url.pathname === "/explore/")
      return html("Explore", `<a href="/me/">me</a><main><input aria-label="Search input"><div id="r"></div></main><script>
        document.querySelector("input").addEventListener("focus", () => { document.getElementById("r").innerHTML = '<a href="/some_friend/">some_friend</a>'; });
        document.querySelector("input").addEventListener("input", () => setTimeout(() => { document.getElementById("r").innerHTML =
          '<a href="/fakehotel/"><div>fakehotel</div><div>Fake Hotel • 12.3K followers</div></a>'; }, 500));</script>`);
    if (url.pathname === "/fakehotel/reels/")
      return html("Fake Hotel (@fakehotel)", CODES.map((c) => `<a href="/fakehotel/reel/${c}/"><img width=90 src="https://scontent.cdninstagram.com/${c}.jpg"></a>`).join(""));
    if (url.pathname === "/fakehotel/") return html("Fake Hotel (@fakehotel) • Instagram photos and videos", "<header>fakehotel 12.3K followers</header>");
    const reel = /^\/reel\/([\w-]+)\//.exec(url.pathname)?.[1];
    if (reel) return html("Reel", `<video width=200 src="https://scontent.cdninstagram.com/${reel}.mp4?efg=${efg}"></video>`);
    return html("Instagram", "home");
  });
}

// eslint-disable-next-line no-empty-pattern -- Playwright needs the fixtures object pattern
test.beforeAll(async ({}, info) => {
  test.skip(!existsSync(resolve(DIST, "manifest.json")), "extension not built (pnpm --filter @hsa/extension build --dev)");
  test.skip(!existsSync(MEDIA), "media fixtures missing (packages/media-web/test/make-fixtures.sh)");
  server = fakeInstagram(info.outputPath("cert"));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const at = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  ctx = await chromium.launchPersistentContext(info.outputPath("profile"), {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--ignore-certificate-errors", "--disable-quic",
      `--host-resolver-rules=MAP *.instagram.com ${at}, MAP instagram.com ${at}, MAP *.cdninstagram.com ${at}, MAP *.fbcdn.net ${at}`],
  });
  await ctx.addCookies([{ name: "ds_user_id", value: "1", domain: "www.instagram.com", path: "/", secure: true }]);
});
test.afterAll(async () => {
  await ctx?.close();
  server?.close();
  await cleanup();
});

test("add a hotel -> finished clip, with Instagram's endpoints broken and no folder; folder later gets the clip", async ({ baseURL }, info) => {
  test.setTimeout(360_000);
  if (!ctx.serviceWorkers().length) await ctx.waitForEvent("serviceworker");
  const app = await ctx.newPage();
  await app.goto(`${baseURL}/#/login`);
  await login(app, "sourcer1");
  await expect(app.getByTestId("banners")).toContainText("Choose the folder");
  await app.getByTestId("import-open").click();
  await app.getByTestId("add-id").fill(`${RUN}F1`);
  await app.getByTestId("add-name").fill("Fake Hotel");
  await app.getByTestId("add-submit").click();
  await expect(app.getByTestId("import-result")).toContainText("Inserted 1");
  await app.keyboard.press("Escape");

  // starts by itself and says what it does
  const row = app.getByTestId("hotel-row").filter({ hasText: `${RUN}F1` });
  await expect(row.getByTestId("progress-line")).toContainText("Looking for the hotel's Instagram account", { timeout: 30_000 });
  await expect(app.getByTestId("now")).toContainText("Looking for the hotel's Instagram account · Fake Hotel");
  await app.screenshot({ path: info.outputPath("1-working.png") });
  await expect(row).toContainText("@fakehotel", { timeout: 120_000 });
  await expect(row.getByTestId("next-step")).toHaveText("Review clips", { timeout: 240_000 });
  expect(apiHits.length).toBeGreaterThan(3); // the endpoints were tried and failed
  await app.screenshot({ path: info.outputPath("2-ready.png") });

  await row.getByTestId("next-step").click();
  await expect(app.getByTestId("clip-video").first()).toBeVisible({ timeout: 30_000 });
  await app.screenshot({ path: info.outputPath("3-hotel.png") });

  // Connect a folder afterwards (a stand-in directory; the real picker cannot run headless): the clip is copied into it.
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${EXT_ID}/settings.html`);
  await panel.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("user-folder", { create: true });
    await new Promise<void>((ok, bad) => {
      const r = indexedDB.open("hsa-ext", 1);
      r.onerror = () => bad(r.error);
      r.onsuccess = () => { const t = r.result.transaction("kv", "readwrite"); t.objectStore("kv").put(dir, "folder"); t.oncomplete = () => { r.result.close(); ok(); }; };
    });
  });
  const { data: clip } = await service().from("clips").select("local_name, hotel_id, hotel:hotels!inner(portal_id)").eq("hotel.portal_id", `${RUN}F1`).not("local_name", "is", null).limit(1).single();
  await expect.poll(() => panel.evaluate(async ([hotel, name]) => {
    try {
      let d = await (await navigator.storage.getDirectory()).getDirectoryHandle("user-folder");
      for (const p of ["clips", hotel!]) d = await d.getDirectoryHandle(p);
      return (await (await d.getFileHandle(name!)).getFile()).size;
    } catch { return 0; }
  }, [clip!.hotel_id as string, clip!.local_name as string]), { timeout: 30_000 }).toBeGreaterThan(10_000);
  await expect(app.getByTestId("banners")).not.toContainText("folder", { timeout: 15_000 });
  await panel.screenshot({ path: info.outputPath("4-panel.png") });

  // Session ended while the login cookie is still there: the app must say so, not "logged in".
  loggedOut = true;
  await app.getByTestId("nav-hotels").click();
  await app.getByTestId("import-open").click();
  await app.getByTestId("add-id").fill(`${RUN}F2`);
  await app.getByTestId("add-name").fill("Second Hotel");
  await app.getByTestId("add-submit").click();
  await expect(app.getByTestId("import-result")).toContainText("Inserted 1");
  await app.keyboard.press("Escape");
  await expect(app.getByTestId("banners")).toContainText("You are logged out of Instagram", { timeout: 90_000 });
  const row2 = app.getByTestId("hotel-row").filter({ hasText: `${RUN}F2` });
  await expect(row2.getByTestId("next-step")).toHaveText("Log in to Instagram");
  await expect(app.getByTestId("now")).toHaveText("Waiting for you to log in to Instagram.");
  await app.screenshot({ path: info.outputPath("5-logged-out.png") });

  // Press the button, log in in that tab (here: the fake serves pages again): work continues by itself.
  await row2.getByTestId("next-step").click();
  await expect.poll(() => ctx.pages().some((p) => p.url().includes("/accounts/login/"))).toBe(true);
  loggedOut = false;
  await ctx.pages().find((p) => p.url().includes("/accounts/login/"))!.goto("https://www.instagram.com/");
  await app.bringToFront();
  await expect(app.getByTestId("banners")).not.toContainText("logged out", { timeout: 15_000 });
  await expect(app.getByTestId("now")).toContainText(/(Looking for|Reading|Downloading|Checking).* · (Fake|Second) Hotel/, { timeout: 40_000 });
});
