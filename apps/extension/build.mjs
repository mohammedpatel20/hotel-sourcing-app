// Build the MV3 extension into dist/ (load unpacked). Usage: node build.mjs [--dev]
// Env: EXT_PAGES_ORIGIN=https://<owner>.github.io  (exact web app origin; added to externally_connectable + allow-list)
//      EXT_EXTRA_ORIGINS=https://a,https://b         (more exact origins, e.g. a custom domain)
//      EXT_DEV_ORIGINS=1                             (same as --dev for origins: also trust http://localhost:3200/3201)
// Release builds (no --dev, no EXT_DEV_ORIGINS) trust ONLY EXT_PAGES_ORIGIN + EXT_EXTRA_ORIGINS (review M2): any
// localhost page could otherwise drive the bridge. A build with no origin at all is refused.
import { build } from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
const dev = process.argv.includes("--dev");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const key = readFileSync(join(here, "manifest.key.pub"), "utf8").trim();

const devOrigins = dev || process.env.EXT_DEV_ORIGINS === "1";
const originOk = (o) => /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o) || (devOrigins && /^http:\/\/localhost:\d+$/.test(o));
const extra = [process.env.EXT_PAGES_ORIGIN, ...(process.env.EXT_EXTRA_ORIGINS ?? "").split(",")].map((s) => (s ?? "").trim().replace(/\/$/, "")).filter(Boolean);
for (const o of extra) if (!originOk(o)) throw new Error(`invalid origin: ${o}`);
const allowedOrigins = [...new Set([...(devOrigins ? ["http://localhost:3200", "http://localhost:3201"] : []), ...extra])];
if (!allowedOrigins.length) console.warn("WARNING: no allowed origins (no web app can connect). Set EXT_PAGES_ORIGIN for a release build, or pass --dev / EXT_DEV_ORIGINS=1 for localhost.");

const buildId = new Date().toISOString();
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: {
    background: join(here, "src/background.ts"),
    offscreen: join(here, "src/offscreen/offscreen.ts"),
    settings: join(here, "src/settings/settings.ts"),
  },
  outdir: dist,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "chrome116",
  splitting: false,
  sourcemap: dev ? "inline" : "linked",
  minify: false, // keep injected page functions readable and their source stable
  legalComments: "none",
  logLevel: "info",
  define: {
    __LOG_LEVEL__: JSON.stringify(dev ? "debug" : "info"),
    __EXT_VERSION__: JSON.stringify(pkg.version),
    __BUILD_ID__: JSON.stringify(buildId),
    __ALLOWED_ORIGINS__: JSON.stringify(allowedOrigins),
  },
});

cpSync(join(here, "src/offscreen/offscreen.html"), join(dist, "offscreen.html"));
cpSync(join(here, "src/settings/settings.html"), join(dist, "settings.html"));
cpSync(join(here, "src/settings/settings.css"), join(dist, "settings.css"));
// mediabunny helper worker (bundled file; extension pages may not start blob: workers). Resolved via @hsa/media-web's deps.
const mediaWebRequire = createRequire(join(here, "../../packages/media-web/package.json"));
const mbMain = mediaWebRequire.resolve("mediabunny");
cpSync(join(dirname(mbMain), "..", "bundles", "mediabunny.worker.js"), join(dist, "mediabunny.worker.js"));

const manifest = {
  manifest_version: 3,
  name: "Hotel Sourcing media engine",
  short_name: "HSA engine",
  version: pkg.version,
  description: "Instagram sourcing, local folder and in-browser video processing for the Hotel Sourcing web app.",
  key,
  minimum_chrome_version: "116",
  background: { service_worker: "background.js", type: "module" },
  options_page: "settings.html",
  side_panel: { default_path: "settings.html" },
  action: { default_title: "Hotel Sourcing settings" },
  permissions: ["offscreen", "scripting", "storage", "unlimitedStorage", "sidePanel"],
  host_permissions: ["https://www.instagram.com/*", "https://*.cdninstagram.com/*", "https://*.fbcdn.net/*"],
  optional_host_permissions: ["https://*/*"],
  ...(allowedOrigins.length ? { externally_connectable: { matches: allowedOrigins.map((o) => `${o}/*`) } } : {}),
  content_security_policy: { extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'" },
};
writeFileSync(join(dist, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
// Written last: a running extension that sees a different id here reloads itself (background.ts).
writeFileSync(join(dist, "build.json"), JSON.stringify({ id: buildId }) + "\n");
console.log(`built ${dist} (v${pkg.version}, origins: ${allowedOrigins.join(" ") || "none"})`);
