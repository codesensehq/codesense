// SPDX-License-Identifier: MIT
/**
 * The parts of a tile ref as the group store's leaf-id grammar bounds them
 * (`src-tauri/src/groups/leaf_id.rs`), so a ref the store would refuse is refused before it is
 * opened as a tab. The cases live in `tests/fixtures/leaf-keys.json`, which both sides read.
 */

/** A workspace id, terminal tab id, story, worktree or note id: `[A-Za-z0-9._-]{1,128}`, not
 *  only dots. */
const LOCAL_ID = /^(?!\.+$)[A-Za-z0-9._-]{1,128}$/;
/** A team or agent name. */
const SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** A pane id, as `panes::is_valid_pane_id` bounds it. */
const PANE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** What a doc path never holds: a control character, a backslash, `~`, or a scheme's `:`. */
// eslint-disable-next-line no-control-regex
const DOC_PATH_REFUSED = /[\u0000-\u001f\u007f-\u009f\\~:]/;

export const isLocalId = (text: string): boolean => LOCAL_ID.test(text);

export const isSegment = (text: string): boolean => SEGMENT.test(text);

export const isPaneId = (text: string): boolean => PANE_ID.test(text);

/** An org, `<owner>/<name>` or `<name>`, each part a local id. */
export function isRepoSlug(text: string): boolean {
  const parts = text.split("/");
  return parts.length <= 2 && parts.every(isLocalId);
}

/** A team-relative doc path: normalized and holding no local path. */
export function isDocPath(path: string): boolean {
  if (path === "" || DOC_PATH_REFUSED.test(path)) return false;
  // A doc path is a logical `/`-delimited content path, never a file-system path.
  // eslint-disable-next-line no-restricted-syntax
  return !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

/** A generic workspace's directory: absolute (`/…` or a drive letter), local (no leading `//`,
 *  `/\`, `\\` or `\/`), at most 4096 characters, no control character, no `.` or `..` segment. */
function isGenericDir(dir: string): boolean {
  if (!(dir.startsWith("/") || /^[A-Za-z]:[/\\]/.test(dir))) return false;
  if (["//", "/\\", "\\\\", "\\/"].some((unc) => dir.startsWith(unc))) return false;
  // eslint-disable-next-line no-control-regex
  if (dir.length > 4096 || /[\u0000-\u001f\u007f-\u009f]/.test(dir)) return false;
  return !dir.split(/[/\\]/).some((segment) => segment === "." || segment === "..");
}

/** A file outside its team's content: absolute and local, held to the generic directory's
 *  rules. */
export const isAbsoluteFilePath = (path: string): boolean => isGenericDir(path);

/** A named workspace's slug. */
const ROOM_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** A workspace's chat room: `story:<story id>`, `remote:<workspace id>`, `ws:<named workspace
 *  slug>` or `generic:<absolute directory>`. */
export function isRoomId(room: string): boolean {
  const colon = room.indexOf(":");
  const rest = room.slice(colon + 1);
  switch (room.slice(0, colon + 1)) {
    case "story:":
    case "remote:":
      return isLocalId(rest);
    case "ws:":
      return ROOM_SLUG.test(rest);
    case "generic:":
      return isGenericDir(rest);
    default:
      return false;
  }
}

/** A page's name, the virtual path's `virtual://<name>`: a pane id's shape. */
export const isPageName = (text: string): boolean => PANE_ID.test(text);

/** The characters a page's rest keeps as they are; it encodes every other one. */
const PAGE_KEPT = /^[A-Za-z0-9._~/-]$/;
const PAGE_ARG_MAX = 1024;

/** A page's rest, as `pageArgOf` encodes it: at most 1024 characters, the kept characters and
 *  `%XX` (upper-case hex, never a kept character), no empty, `.` or `..` segment, and UTF-8
 *  with no control character once decoded. */
export function isPageArg(arg: string): boolean {
  if (arg === "" || arg.length > PAGE_ARG_MAX) return false;
  if (arg.split("/").some((segment) => segment === "" || segment === "." || segment === ".."))
    return false;
  for (let i = 0; i < arg.length; i += 1) {
    if (PAGE_KEPT.test(arg[i])) continue;
    const hex = /^%([0-9A-F]{2})/.exec(arg.slice(i))?.[1];
    if (hex === undefined || PAGE_KEPT.test(String.fromCharCode(parseInt(hex, 16)))) return false;
    i += 2;
  }
  return pageArgText(arg) !== null;
}

/** A page's rest decoded, or null when it is not UTF-8 or holds a control character. */
export function pageArgText(arg: string): string | null {
  try {
    const text = decodeURIComponent(arg);
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u001f\u007f-\u009f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

/** `text` as a page's rest: every character but the kept ones as `%XX`. */
export function pageArgOf(text: string): string | null {
  try {
    return encodeURIComponent(text)
      .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
      .replaceAll("%2F", "/");
  } catch {
    return null;
  }
}
