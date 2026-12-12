// SPDX-License-Identifier: MIT
/**
 * Creates what the New menu picks: a file of a registered type, a folder, or a file of any name,
 * at once, under a free starting name, and never over something that is there. Team files go
 * through the gated `create_file`, which takes the starter content. "Only me" files go through
 * `create_scratch_file`, then the starter is written after it; a starter that fails to write
 * takes the new file away again, so nothing half-made stays.
 */
import { join } from "@/shared/lib/path";
import {
  createFile,
  createScratchFile,
  deleteContentFile,
  listDirectory,
  writeContentFile,
} from "@/tauri/commands";

import { createContent, baseName } from "./structural-ops";
import { startingName } from "./new-doc-names";
import {
  NEW_FOLDER_NAME,
  NEW_OTHER_NAME,
  type NewDocType,
  type NewFixedRow,
  type NewPick,
} from "./new-doc-types";

/** The kept file inside a new folder: the content repo does not keep an empty one. */
const FOLDER_KEEP_FILE = ".gitkeep";

export interface NewDocDeps {
  createFile: typeof createFile;
  createScratchFile: typeof createScratchFile;
  deleteContentFile: typeof deleteContentFile;
  listDirectory: typeof listDirectory;
  writeContentFile: typeof writeContentFile;
}

const DEFAULT_DEPS: NewDocDeps = {
  createFile,
  createScratchFile,
  deleteContentFile,
  listDirectory,
  writeContentFile,
};

/** The names in `dir`, or an empty set when it can't be listed (a folder not made yet). */
export async function siblingNames(
  dir: string,
  deps: Pick<NewDocDeps, "listDirectory"> = DEFAULT_DEPS,
): Promise<Set<string>> {
  try {
    return new Set((await deps.listDirectory(dir)).map((e) => e.name));
  } catch {
    return new Set();
  }
}

export type CreateNewResult =
  | {
      ok: true;
      /** The file, or for a folder the folder itself. */
      path: string;
      name: string;
      isDir: boolean;
    }
  | { ok: false; error: string; name: string };

/** What a pick starts as: its starting name's parts, its starter content and whether it's a folder. */
function shapeOf(pick: NewPick): {
  startName: string;
  extension: string;
  starter: string;
  isDir: boolean;
} {
  if ("extension" in pick) {
    const t = pick as NewDocType;
    return { startName: t.startName, extension: t.extension, starter: t.starter, isDir: false };
  }
  const fixed = pick as NewFixedRow;
  return fixed.id === "folder"
    ? { startName: NEW_FOLDER_NAME, extension: "", starter: "", isDir: true }
    : { startName: NEW_OTHER_NAME, extension: "", starter: "", isDir: false };
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Creates `pick` in `dir` under the first free starting name ("Untitled.md", then "Untitled
 * 2.md"). With `onlyMe`, in the private space at `dir`'s place in team `org`/`team`.
 */
export async function createNew(
  args: { dir: string; pick: NewPick; onlyMe?: { org: string; team: string } | null },
  deps: NewDocDeps = DEFAULT_DEPS,
): Promise<CreateNewResult> {
  const { dir, pick, onlyMe } = args;
  const { startName, extension, starter, isDir } = shapeOf(pick);
  if (onlyMe) {
    const name = startingName(startName, extension, 1);
    const keep = isDir ? join(name, FOLDER_KEEP_FILE) : name;
    let made: string;
    try {
      // A folder is its kept file; the private space numbers a name that is taken.
      made = await deps.createScratchFile(
        onlyMe.org,
        onlyMe.team,
        isDir ? join(dir, name) : dir,
        isDir ? FOLDER_KEEP_FILE : keep,
      );
    } catch (e) {
      return { ok: false, error: msg(e), name };
    }
    if (starter) {
      try {
        await deps.writeContentFile(made, starter);
      } catch (e) {
        await deps.deleteContentFile(made).catch(() => undefined);
        return { ok: false, error: msg(e), name };
      }
    }
    const path = isDir ? made.slice(0, made.length - FOLDER_KEEP_FILE.length - 1) : made;
    return { ok: true, path, name: baseName(path), isDir };
  }
  const taken = await siblingNames(dir, deps);
  for (let n = 1; n <= 99; n++) {
    const name = startingName(startName, extension, n);
    if ([...taken].some((t) => t.toLowerCase() === name.toLowerCase())) continue;
    const r = isDir
      ? await createContent(join(dir, name), FOLDER_KEEP_FILE, deps, "")
      : await createContent(dir, name, deps, starter);
    if (r.ok)
      return { ok: true, path: isDir ? join(dir, name) : (r.path ?? join(dir, name)), name, isDir };
    // Taken since the listing: the next number.
    if (r.collision) continue;
    return { ok: false, error: r.error, name };
  }
  return {
    ok: false,
    error: "Too many files with that name",
    name: startingName(startName, extension, 1),
  };
}
