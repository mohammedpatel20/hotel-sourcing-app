import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

/** Content-Security-Policy meta tag. Production is strict (no inline/eval scripts); dev allows what Vite HMR needs. */
function csp(mode: string, supabaseUrl: string): Plugin {
  const dev = mode === "development";
  const sb = supabaseUrl.replace(/\/$/, "");
  const sbWs = sb.replace(/^http/, "ws");
  const policy = [
    "default-src 'self'",
    `script-src 'self'${dev ? " 'unsafe-inline' 'unsafe-eval'" : ""}`,
    `style-src 'self'${dev ? " 'unsafe-inline'" : ""}`,
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
    "font-src 'self'",
    `connect-src 'self' ${sb} ${sbWs} https://api.anthropic.com${dev ? " ws: http://localhost:*" : ""}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");
  return {
    name: "hsa-csp",
    transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: policy }, injectTo: "head-prepend" }],
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "VITE_");
  return {
    base: env.VITE_BASE || "/",
    plugins: [react(), tailwindcss(), csp(mode, env.VITE_SUPABASE_URL || "http://127.0.0.1:55321")],
    server: { port: 3200, strictPort: true },
    preview: { port: 3201, strictPort: true },
    // No source maps in the published build (Pages is public); dev server keeps its own maps.
    build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 2000 },
  };
});
