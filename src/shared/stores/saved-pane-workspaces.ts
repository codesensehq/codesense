// SPDX-License-Identifier: MIT
/**
 * The saved workspace each pane (right, bottom) showed, kept on this Mac, by workspace id. The
 * pane restore puts each back at the next start (`pane-workspaces.ts`), and the launch's fold of
 * the workspaces a slot showed (`flattenSavedTrees`) leaves those alone, so they come back with
 * their own tiles.
 */
export type SavedPane = "right" | "bottom";

export const SAVED_PANE_WORKSPACES_KEY = "codesense.pane-workspaces";

export function readSavedPaneWorkspaces(): Partial<Record<SavedPane, string>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAVED_PANE_WORKSPACES_KEY) ?? "{}");
    return parsed && typeof parsed === "object"
      ? (parsed as Partial<Record<SavedPane, string>>)
      : {};
  } catch {
    return {};
  }
}
