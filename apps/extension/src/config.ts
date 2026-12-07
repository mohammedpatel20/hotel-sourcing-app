// Build-time configuration (esbuild `define`) and constants shared by the extension's contexts.
declare const __ALLOWED_ORIGINS__: string[] | undefined;
declare const __EXT_VERSION__: string | undefined;

/** Origins that may call the extension (checked against sender.origin; exact match). */
export const ALLOWED_ORIGINS: readonly string[] =
  typeof __ALLOWED_ORIGINS__ !== "undefined" ? __ALLOWED_ORIGINS__ : ["http://localhost:3200", "http://localhost:3201"];

export const EXT_VERSION: string = typeof __EXT_VERSION__ !== "undefined" ? __EXT_VERSION__ : "0.0.0";

export function isAllowedOrigin(origin: string | undefined, allow: readonly string[] = ALLOWED_ORIGINS): boolean {
  return typeof origin === "string" && allow.includes(origin);
}

export const IG_ORIGIN = "https://www.instagram.com";
/** Human pace between Instagram page actions (ms). */
export const IG_MIN_GAP_MS = 3000;
export const IG_MAX_GAP_MS = 6000;
/** Breaker hint for IG_CHALLENGE / IG_RATE_LIMITED (web app pauses IG jobs 3 h). */
export const IG_BREAKER_S = 3 * 60 * 60;
/** chrome.storage.local key holding the Client Portal origin chosen in settings. */
export const PORTAL_ORIGIN_KEY = "portalOrigin";
