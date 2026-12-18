// Two places for files:
//  - work storage: the extension's own private disk space (OPFS). Always writable, no permission prompt, so processing
//    never stops because Chrome dropped the folder permission. Raw reels live only here.
//  - the user's chosen folder: gets a copy of every finished clip (clips/) and the exports (export/).
// The user's chosen local folder: handle persisted in IndexedDB (extension origin), shared by the
// settings page (picks it) and the offscreen document (uses it). Layout is fixed by @hsa/ig-bridge `paths`.
import { fail } from "../errors";

const DB = "hsa-ext";
const STORE = "kv";
const KEY = "folder";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}

export const loadFolderHandle = () => tx<FileSystemDirectoryHandle | undefined>("readonly", (s) => s.get(KEY));
export const saveFolderHandle = (h: FileSystemDirectoryHandle) => tx("readwrite", (s) => s.put(h, KEY));

export interface FolderStatus { ready: boolean; name: string | null; permission: PermissionState | "none" }

export async function folderStatus(): Promise<FolderStatus> {
  const h = await loadFolderHandle();
  if (!h) return { ready: false, name: null, permission: "none" };
  const permission = await h.queryPermission({ mode: "readwrite" });
  return { ready: permission === "granted", name: h.name, permission };
}

/** Root handle with readwrite permission, else NO_FOLDER (offscreen cannot prompt: no user gesture). */
export async function requireRoot(): Promise<FileSystemDirectoryHandle> {
  const h = await loadFolderHandle();
  if (!h) throw fail("NO_FOLDER", "no folder chosen; open extension settings");
  if ((await h.queryPermission({ mode: "readwrite" })) !== "granted") throw fail("NO_FOLDER", "folder permission not granted; re-grant in extension settings");
  return h;
}

const isNotFound = (e: unknown) => (e as { name?: string } | null)?.name === "NotFoundError" || (e as { name?: string } | null)?.name === "TypeMismatchError";

export async function getDir(root: FileSystemDirectoryHandle, parts: readonly string[], create: boolean): Promise<FileSystemDirectoryHandle | null> {
  let d = root;
  for (const p of parts) {
    try { d = await d.getDirectoryHandle(p, { create }); } catch (e) { if (!create && isNotFound(e)) return null; throw e; }
  }
  return d;
}

/** File handle at parts (last = file name). Returns null when missing and !create. */
export async function getFile(root: FileSystemDirectoryHandle, parts: readonly string[], create: boolean): Promise<FileSystemFileHandle | null> {
  const dir = await getDir(root, parts.slice(0, -1), create);
  if (!dir) return null;
  try { return await dir.getFileHandle(parts[parts.length - 1]!, { create }); } catch (e) { if (!create && isNotFound(e)) return null; throw e; }
}

/** The extension's private on-disk storage (same layout as the chosen folder). */
export const workRoot = () => navigator.storage.getDirectory();

async function readFrom(root: FileSystemDirectoryHandle, parts: readonly string[]): Promise<File | null> {
  const f = await (await getFile(root, parts, false))?.getFile();
  return f && f.size > 0 ? f : null;
}

/** A non-empty file from work storage, else from the chosen folder when it is accessible (files of older versions). */
export async function findFile(parts: readonly string[]): Promise<File | null> {
  const own = await readFrom(await workRoot(), parts);
  if (own) return own;
  const h = await loadFolderHandle();
  return h && (await h.queryPermission({ mode: "readwrite" })) === "granted" ? readFrom(h, parts) : null;
}

/** Copy finished clips that are missing in the chosen folder (made while it was disconnected). Returns files copied. */
export async function syncClips(): Promise<number> {
  const root = await requireRoot();
  const clips = await getDir(await workRoot(), ["clips"], false);
  if (!clips) return 0;
  let n = 0;
  for await (const hotel of clips.values()) {
    if (hotel.kind !== "directory") continue;
    for await (const fh of (hotel as FileSystemDirectoryHandle).values()) {
      if (fh.kind !== "file" || !fh.name.endsWith(".mp4")) continue; // skips Chrome's swap files
      const parts = ["clips", hotel.name, fh.name];
      const f = await (fh as FileSystemFileHandle).getFile();
      if (!f.size || (await readFrom(root, parts))?.size === f.size) continue;
      await writeFile(root, parts, f);
      n++;
    }
  }
  return n;
}

/** Write a Blob or stream atomically (Chrome writes to a swap file and commits on close). */
export async function writeFile(root: FileSystemDirectoryHandle, parts: readonly string[], data: Blob | string | ReadableStream<Uint8Array>): Promise<number> {
  const fh = (await getFile(root, parts, true))!;
  const w = await fh.createWritable();
  try {
    if (data instanceof ReadableStream) await data.pipeTo(w); // pipeTo closes w
    else { await w.write(data); await w.close(); }
  } catch (e) {
    await w.abort().catch(() => undefined);
    throw e;
  }
  return (await fh.getFile()).size;
}

/** Count files under a directory (recursive). */
export async function countFiles(dir: FileSystemDirectoryHandle): Promise<number> {
  let n = 0;
  for await (const h of dir.values()) n += h.kind === "file" ? 1 : await countFiles(h as FileSystemDirectoryHandle);
  return n;
}
