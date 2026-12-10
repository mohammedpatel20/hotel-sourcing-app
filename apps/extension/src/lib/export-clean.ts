// Re-export cleanup (review M4): which entries of an existing export folder are stale. Pure, unit-tested.

export interface DirEntryLite {
  name: string;
  kind: "file" | "directory";
}

/**
 * Files to delete from export/{folderName}/ before writing a new export: only `.mp4` files (any case) that are not
 * in the new file list. submission.csv is always overwritten; directories and other files are never touched.
 */
export function staleExportFiles(entries: readonly DirEntryLite[], keep: readonly string[]): string[] {
  const k = new Set(keep);
  return entries.filter((e) => e.kind === "file" && /\.mp4$/i.test(e.name) && !k.has(e.name)).map((e) => e.name).sort();
}
