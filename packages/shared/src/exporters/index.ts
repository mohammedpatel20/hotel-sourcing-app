import type { Exporter } from "../exporter";
import { GoogleExporter } from "./google";
import { LocalExporter } from "./local";

export { LocalExporter, GoogleExporter };

/** Exporter for `target` (default EXPORT_TARGET env, else local). */
export function getExporter(target: "local" | "google" = (process.env.EXPORT_TARGET as "local" | "google") || "local"): Exporter {
  if (target === "google") return GoogleExporter.fromEnv();
  if (target === "local") return new LocalExporter();
  throw new Error(`unknown EXPORT_TARGET: ${target}`);
}
