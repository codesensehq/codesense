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
