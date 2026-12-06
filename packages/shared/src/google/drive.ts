import { Readable } from "node:stream";
import type { drive_v3 } from "googleapis";

const FOLDER_MIME = "application/vnd.google-apps.folder";
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export interface DriveCtx {
  drive: drive_v3.Drive;
  /** Shared Drive id; also the root parent for hotel folders. */
  sharedDriveId: string;
}

async function findByName(c: DriveCtx, parentId: string, name: string, mimeType?: string): Promise<string | null> {
  const q = [`name = '${esc(name)}'`, `'${esc(parentId)}' in parents`, "trashed = false", mimeType ? `mimeType = '${mimeType}'` : null]
    .filter(Boolean)
    .join(" and ");
  const res = await c.drive.files.list({
    q,
    fields: "files(id)",
    pageSize: 1,
    corpora: "drive",
    driveId: c.sharedDriveId,
    includeItemsFromAllDrives: true,
    supportsAllDrives: true,
  });
  return res.data.files?.[0]?.id ?? null;
}

export function folderUrl(id: string): string {
  return `https://drive.google.com/drive/folders/${id}`;
}

/** Find or create a folder named `name` under `parentId`. */
export async function ensureFolder(c: DriveCtx, name: string, parentId: string = c.sharedDriveId): Promise<string> {
  const existing = await findByName(c, parentId, name, FOLDER_MIME);
  if (existing) return existing;
  const res = await c.drive.files.create({
    requestBody: { name, mimeType: FOLDER_MIME, parents: [parentId] },
    fields: "id",
    supportsAllDrives: true,
  });
  if (!res.data.id) throw new Error(`drive: folder ${name} not created`);
  return res.data.id;
}

/** Upload (or overwrite by name) an mp4 into a folder. Returns file id and web link. */
export async function uploadFile(
  c: DriveCtx, folderId: string, name: string, data: Buffer,
): Promise<{ id: string; url: string }> {
  const media = { mimeType: "video/mp4", body: Readable.from(data) };
  const existing = await findByName(c, folderId, name);
  const res = existing
    ? await c.drive.files.update({ fileId: existing, media, fields: "id,webViewLink", supportsAllDrives: true })
    : await c.drive.files.create({
        requestBody: { name, parents: [folderId] },
        media,
        fields: "id,webViewLink",
        supportsAllDrives: true,
      });
  const id = res.data.id;
  if (!id) throw new Error(`drive: upload of ${name} returned no id`);
  return { id, url: res.data.webViewLink ?? `https://drive.google.com/file/d/${id}/view` };
}

/** Grant anyone-with-link reader on a file or folder (no-op if already granted). */
export async function shareAnyoneReader(c: DriveCtx, fileId: string): Promise<void> {
  const list = await c.drive.permissions.list({ fileId, fields: "permissions(id,type,role)", supportsAllDrives: true });
  if (list.data.permissions?.some((p) => p.type === "anyone")) return;
  await c.drive.permissions.create({
    fileId,
    requestBody: { type: "anyone", role: "reader" },
    supportsAllDrives: true,
  });
}
