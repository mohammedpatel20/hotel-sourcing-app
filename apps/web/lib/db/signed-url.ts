import { BUCKETS } from "@hsa/shared";
import type { Db } from "@/lib/server/http";
import { publicUrl, serverUrl } from "@/lib/supabase/config";

const TTL_S = 3600;

/** Inside Docker the server talks to host.docker.internal; the browser needs the public origin. */
function toPublic(url: string): string {
  const s = serverUrl();
  const p = publicUrl();
  return s && p && s !== p && url.startsWith(s) ? p + url.slice(s.length) : url;
}

export async function signClipUrl(db: Db, storagePath: string): Promise<{ url: string; expiresAt: string } | null> {
  const { data } = await db.storage.from(BUCKETS.clips).createSignedUrl(storagePath, TTL_S);
  return data ? { url: toPublic(data.signedUrl), expiresAt: new Date(Date.now() + TTL_S * 1000).toISOString() } : null;
}

/** path -> signed url (missing/failed paths are absent). */
export async function signClipUrls(db: Db, paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(paths)];
  if (!uniq.length) return out;
  const { data } = await db.storage.from(BUCKETS.clips).createSignedUrls(uniq, TTL_S);
  for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, toPublic(d.signedUrl));
  return out;
}
