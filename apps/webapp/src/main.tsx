import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createLogger } from "./lib/log";
import "./index.css";

const log = createLogger("webapp");
window.addEventListener("unhandledrejection", (e) => log.error({ err: e.reason }, "unhandled rejection"));
window.addEventListener("error", (e) => log.error({ err: e.error ?? e.message }, "uncaught error"));

// Frame-buster (review L12): a <meta> CSP cannot set frame-ancestors and GitHub Pages sends no headers, so refuse
// to render inside any frame (clickjacking of the QC buttons). Hosting with headers later: add frame-ancestors 'none'.
function isFramed(): boolean {
  try {
    return window.top !== window.self;
  } catch {
    return true; // cross-origin top: access throws
  }
}
const framed = isFramed();
if (framed) {
  log.warn("app loaded inside a frame; not rendering");
  document.body.textContent = "This app cannot be shown inside a frame.";
} else {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
