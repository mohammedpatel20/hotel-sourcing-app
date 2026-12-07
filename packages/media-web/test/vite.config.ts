// Vite config for the Playwright harness (no import of "vite": plain object). Root = this folder:
// /harness/index.html is the page, /fixtures/*.mp4 the fixtures, publicDir serves mediabunny.worker.js at /.
const root = new URL(".", import.meta.url).pathname;
export default {
  root,
  publicDir: `${root}../node_modules/mediabunny/dist/bundles`,
  server: { port: 3215, strictPort: true, host: "127.0.0.1" },
  logLevel: "warn",
};
