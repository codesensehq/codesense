// SPDX-License-Identifier: MIT
/**
 * Which tabs can move to another window. A tab renders in a satellite from its path and the
 * satellite's own state, so a file, a dashboard or a story page always can. A `virtual://`
 * tab can only when its view needs nothing from `main` (no `main`-only store or command, no
 * check against `main`'s active tab), and the ones that qualify are listed in one file that
 * Rust reads too (`moves.rs`'s `rehydrate_check` refuses the rest as `not_rehydratable`).
 *
 * An id matches an entry when it equals it or starts with it followed by `/`. Adding a
 * prefix is one line in the list and one test row.
 */
import REHYDRATABLE_VIRTUAL from "../../../src-tauri/src/windows/fixtures/rehydratable-virtual.json";

const VIRTUAL_SCHEME = "virtual://";

/** The text a tab that can't move shows on its disabled move entry. */
export const NOT_REHYDRATABLE_TEXT = "This tab can’t be reopened in another window";

/** Whether the tab with this path can render in another window. */
export function isRehydratable(path: string): boolean {
  if (!path.startsWith(VIRTUAL_SCHEME)) return true;
  return REHYDRATABLE_VIRTUAL.some((entry) => path === entry || path.startsWith(`${entry}/`));
}
