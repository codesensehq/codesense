// SPDX-License-Identifier: MIT
/**
 * What a file tile's ⋯ does to its file, and what an agent's file tools ask the window to do:
 * rename (the tab follows the new name), duplicate, new file of the same type, restore a version.
 * The disk work is Rust's (`file_ops.rs`); this follows it in the tiles. The same file ops run from
 * the menu (a person) and from the MCP tools (`file_rename` and the rest), which reach the window
 * as `file.*` requests (`handleFileRequest`).
 */
import { toast } from "sonner";

import { getErrorMessage } from "@/shared/lib/error-message";
import { basename, dirname } from "@/shared/lib/path";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { noteFileWriter, noteOwnWrite } from "@/shared/tiling/file-save-state";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import {
  createFile,
  fileDuplicate,
  fileRename,
  fileRestoreRevision,
  writeWorktreeFile,
} from "@/tauri/commands";

import { exportFileToPath } from "./export-pdf";
import { bumpFileVersion } from "./file-versions";
import { showInGonePlace } from "./not-found-actions";
import { readTileDocFile } from "./tile-doc-file";
import { isTileFileEditing, setTileFileEditing } from "./tile-file-edit";
import { parseReveal, requestReveal } from "./tile-file-reveal";
import { fileTileKeyOf, forgetFileTileState, openFileInTiles } from "./tile-key-actions";
import { flushTileFile } from "./tile-save-flush";

/** The extension of `name` with its dot, or "". */
const extensionOf = (name: string): string => /(\.[^./\\]+)$/.exec(name)?.[1] ?? "";

/** The name a rename to `typed` makes of `current`: the typed name, keeping the file's extension
 *  when the person typed none. Null for an empty name or one that has a path in it. */
export function renamedFileName(current: string, typed: string): string | null {
  const name = typed.trim();
  if (!name || /[/\\]/.test(name) || name === "." || name === "..") return null;
  return extensionOf(name) ? name : `${name}${extensionOf(current)}`;
}

/** The team whose tiles hold `tileKey`'s file: the active team's. */
const teamOfTiles = (): string => getActiveTeamKey();

/** Moves the open tab of the file at `from` onto `to`, in the place it held, as a file's rename
 *  does; its Source mode goes with it. False when no tile held `from`. */
export function followFileRename(from: string, to: string): boolean {
  const teamKey = teamOfTiles();
  return followTileRename(teamKey, fileTileKeyOf(teamKey, from), fileTileKeyOf(teamKey, to));
}

/** Moves `teamKey`'s tab of `oldKey` onto `newKey`, as a renamed file's tab follows it. */
export function followTileRename(
  teamKey: string,
  oldKey: string | null,
  newKey: string | null,
): boolean {
  if (!oldKey || !newKey || oldKey === newKey) return false;
  const source = isTileFileEditing(oldKey);
  const moved = showInGonePlace(teamKey, oldKey, newKey);
  if (moved && source) setTileFileEditing(newKey, true);
  forgetFileTileState(oldKey);
  return moved;
}

/** Saves the tile's pending edit first, so a rename or a copy never leaves the edit behind. */
async function saved(tileKey: string): Promise<boolean> {
  const failure = await flushTileFile(tileKey, "tiles");
  if (failure === null) return true;
  toast.error(`Could not save first: ${failure}`);
  return false;
}

/** Renames the file of the tile `tileKey` to `typed` and moves the tab onto it. Says why in a
 *  toast when it can't. */
export async function renameFileTile(tileKey: string, typed: string): Promise<boolean> {
  const file = readTileDocFile(tileKey);
  if (!file) return false;
  const name = renamedFileName(basename(file.filePath), typed);
  if (!name) {
    toast.error("A file name has no slash and isn't empty");
    return false;
  }
  if (name === basename(file.filePath)) return true;
  if (!(await saved(tileKey))) return false;
  try {
    const moved = await fileRename(file.filePath, name);
    followFileRename(moved.from, moved.to);
    return true;
  } catch (e) {
    toast.error(`Could not rename: ${getErrorMessage(e)}`);
    return false;
  }
}

/** Copies the file of the tile `tileKey` to a sibling and opens the copy beside it. */
export async function duplicateFileTile(tileKey: string): Promise<boolean> {
  const file = readTileDocFile(tileKey);
  if (!file) return false;
  if (!(await saved(tileKey))) return false;
  try {
    const copy = await fileDuplicate(file.filePath);
    openFileInTiles(teamOfTiles(), copy.to, undefined, { besideKey: tileKey });
    return true;
  } catch (e) {
    toast.error(`Could not duplicate: ${getErrorMessage(e)}`);
    return false;
  }
}

/** What a new file of each type starts with. */
function startOf(path: string): string {
  if (/\.html?$/i.test(path))
    return '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Untitled</title></head>\n<body>\n</body>\n</html>\n';
  if (/\.excalidraw$/i.test(path))
    return '{"type":"excalidraw","version":2,"source":"codesense","elements":[],"appState":{},"files":{}}\n';
  return "";
}

const NEW_FILE_TRIES = 50;

/** Makes "Untitled.‹ext›" (then "Untitled 2.‹ext›", …) beside the file of `tileKey`, of its type,
 *  and opens it beside the tile. */
export async function newFileLike(tileKey: string): Promise<boolean> {
  const file = readTileDocFile(tileKey);
  if (!file) return false;
  const ext = extensionOf(file.filePath);
  const inTeam = tileKindOf(tileKey) === "file";
  for (let n = 1; n <= NEW_FILE_TRIES; n += 1) {
    const path = `${dirname(file.filePath)}/Untitled${n > 1 ? ` ${n}` : ""}${ext}`;
    try {
      if (inTeam) await createFile(path, startOf(path));
      else await writeWorktreeFile(path, startOf(path), "absent");
    } catch (e) {
      // A taken name tries the next one; anything else is the answer.
      if (/exist|conflict/i.test(getErrorMessage(e))) continue;
      toast.error(`Could not create a file: ${getErrorMessage(e)}`);
      return false;
    }
    openFileInTiles(teamOfTiles(), path, undefined, { besideKey: tileKey });
    return true;
  }
  toast.error("Could not find a free name for a new file");
  return false;
}

/** Puts the version of the file at `sha` back on disk. The tile reloads it as any outside write;
 *  the person's own restore is no outside change, so it names no writer. */
export async function restoreFileRevision(path: string, sha: string): Promise<boolean> {
  try {
    noteOwnWrite(path);
    await fileRestoreRevision(path, sha);
    noteOwnWrite(path);
    // A Word, Excel or PDF file is redrawn from its bytes, not watched: tell its tile.
    bumpFileVersion(path);
    return true;
  } catch (e) {
    toast.error(`Could not restore: ${getErrorMessage(e)}`);
    return false;
  }
}

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value ? value : undefined;

/**
 * The window's side of the MCP file tools (`file.*` requests from Rust): `file.writer` names the
 * agent that is about to write `path`; `file.renamed` moves an open tab onto the renamed file;
 * `file.show` applies a `tile_open`'s `mode` and `at` to the tile; `file.export` renders the file
 * to `dest` with no dialog; `file.changed` says an agent wrote `path` (`sheet_write`): its open
 * tile reloads and shows the first cell written (`at`).
 */
export async function handleFileRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (op) {
    case "file.writer": {
      const name = text(args.name);
      const paths = Array.isArray(args.path) ? args.path : [args.path];
      if (name) for (const path of paths) if (typeof path === "string") noteFileWriter(path, name);
      return { ok: true };
    }
    case "file.renamed": {
      // The tiles are named by Rust, in the team that owns the file, whatever team is active.
      const teamKey = text(args.teamKey);
      const followed =
        !!teamKey &&
        followTileRename(teamKey, text(args.fromKey) ?? null, text(args.toKey) ?? null);
      return { followed };
    }
    case "file.show": {
      const key = text(args.tileKey);
      const kind = key ? tileKindOf(key) : null;
      if (!key || (kind !== "file" && kind !== "path")) return { shown: false };
      const mode = text(args.mode);
      if (mode === "source" || mode === "rendered") setTileFileEditing(key, mode === "source");
      const at = text(args.at);
      const target = at ? parseReveal(at) : null;
      if (target) requestReveal(key, target);
      return { shown: true };
    }
    case "file.changed": {
      const path = text(args.path);
      if (!path) throw new Error("file.changed needs path");
      bumpFileVersion(path);
      // The file's tile, as Rust names it in the team that owns the file.
      const key = text(args.tileKey);
      // A block's first cell: `'Notes'!C2:D3` shows C2.
      const at = text(args.at)?.replace(/:[^!:]*$/, "");
      const target = at ? parseReveal(at) : null;
      if (key && target) requestReveal(key, target);
      return { shown: !!key };
    }
    case "file.export": {
      const path = text(args.path);
      const format = text(args.format);
      const dest = text(args.dest);
      if (!path || !format || !dest) throw new Error("file.export needs path, format and dest");
      const key = fileTileKeyOf(teamOfTiles(), path);
      const root = (key && readTileDocFile(key)?.teamContentPath) || dirname(path);
      await exportFileToPath(path, root, format, dest);
      return { dest };
    }
    default:
      throw new Error(`Unknown file request ${op}`);
  }
}
