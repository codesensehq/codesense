// SPDX-License-Identifier: MIT
/**
 * The pure rules behind "New": which name a new file starts with, which folder it goes in, and
 * whether a typed name can be kept.
 */
import { dirname } from "@/shared/lib/path";
import { isInstalledNavPath } from "@/shared/lib/pipeline-graph/composite-to-repo-scan";

/**
 * The starting name for try number `n` (1-based) of `startName` + `extension`: "Untitled.md",
 * then "Untitled 2.md", "Untitled 3.md". A folder has no extension: "New folder", "New folder 2".
 */
export function startingName(startName: string, extension: string, n: number): string {
  return n <= 1 ? `${startName}${extension}` : `${startName} ${n}${extension}`;
}

/** The first free starting name, given a test for a name taken in the folder (case-blind: the
 *  folders live on case-insensitive disks too). Null past `limit` tries. */
export function firstFreeName(
  startName: string,
  extension: string,
  isTaken: (name: string) => boolean,
  limit = 99,
): string | null {
  for (let n = 1; n <= limit; n++) {
    const name = startingName(startName, extension, n);
    if (!isTaken(name)) return name;
  }
  return null;
}

/** What a name can't contain, shown as the field's error. */
export const NAME_CHARS_ERROR = "Names can't contain / or :";

/** The error for taking a name that is there already. */
export const nameTakenError = (name: string) => `A file named “${name}” already exists here`;

/**
 * Why `name` can't be kept, or null when it can. `siblings` are the names in the folder; `own` is
 * the name the row starts with, which is no clash with itself.
 */
export function nameError(
  name: string,
  siblings: ReadonlySet<string>,
  own?: string,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Type a name";
  if (/[/\\:]/.test(trimmed)) return NAME_CHARS_ERROR;
  if (trimmed === "." || trimmed === "..") return "Type a name";
  const lower = trimmed.toLowerCase();
  if (own && lower === own.toLowerCase()) return null;
  for (const s of siblings) if (s.toLowerCase() === lower) return nameTakenError(trimmed);
  return null;
}

/** The base name of `name` without its last extension, for selecting it in the field. */
export function baseOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Where a new file goes: the selected tree folder, else the focused file's folder, else the root. */
export function targetFolder(args: {
  selectedFolder: string | null;
  focusedFile: string | null;
  root: string;
}): string {
  if (args.selectedFolder) return args.selectedFolder;
  if (args.focusedFile) return dirname(args.focusedFile);
  return args.root;
}

/** Why nothing can be created in `dir`, or null when something can: an installed source repo's
 *  files are browse-only. */
export function readOnlyReason(dir: string): string | null {
  return isInstalledNavPath(dir) ? "Installed files are read-only" : null;
}
