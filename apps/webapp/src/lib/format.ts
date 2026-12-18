export function ago(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "-";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function countdown(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  const m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : m > 0 ? `${m}m ${s % 60}s` : `${s}s`;
}

export const usd = (n: number | null | undefined) => (n == null ? "-" : `$${n.toFixed(2)}`);
export const igHandle = (h: string) => h.replace(/^@/, "");
const NOT_HANDLES = new Set(["p", "reel", "reels", "explore", "stories", "accounts", "direct"]);
/** Instagram handle from "@name", "name" or a profile link; null when it is none of these. */
export function parseIgHandle(input: string | null | undefined): string | null {
  const t = input?.trim() ?? "";
  const h = t.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#\s]+)/i)?.[1] ?? t.replace(/^@/, "");
  return /^[A-Za-z0-9_][A-Za-z0-9._]{0,29}$/.test(h) && !NOT_HANDLES.has(h.toLowerCase()) && !/^(www\.)?instagram\.com$/i.test(h) ? h : null;
}

/** Compare dotted versions: -1 a<b, 0 equal, 1 a>b. Non-numeric parts count as 0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
/**
 * Poster <img> src: always "data:image/jpeg;base64," + a strict base64 body (review L9). Accepts the bare base64
 * or the same data:image/jpeg URL; anything else (other data: types such as SVG, URLs) -> null.
 */
export function posterSrc(b64: string | null | undefined): string | null {
  if (!b64) return null;
  const prefix = "data:image/jpeg;base64,";
  const body = b64.startsWith(prefix) ? b64.slice(prefix.length) : b64;
  return body.length > 0 && body.length % 4 === 0 && B64.test(body) ? prefix + body : null;
}
