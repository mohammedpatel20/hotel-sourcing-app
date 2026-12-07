import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { createLogger } from "./lib/log";
import "./index.css";

const log = createLogger("webapp");
window.addEventListener("unhandledrejection", (e) => log.error({ err: e.reason }, "unhandled rejection"));
window.addEventListener("error", (e) => log.error({ err: e.error ?? e.message }, "uncaught error"));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
