// SPDX-License-Identifier: MIT
/**
 * The file area's state: the tabs a nav file click opens beside main's workspace (on its left, or
 * on its right when the person moved it there), the one it shows, and the width the person dragged
 * it to. It is window state, kept in the viewer
 * store beside the right pane's and saved with the window (`fileArea`): it belongs to no
 * workspace, so no layout tree, group file or layout undo ever holds it.
 *
 * The area is open while it holds a tab: closing the last tab closes it, and its width stays for
 * the next time it opens. An open area can be hidden, which keeps its tabs: it draws nothing until
 * it is shown again, by the button that says so, ⌥⌘B, or a nav file click. The ops here are pure; the actions that write the store are
 * `features/shell/file-area/file-area.ts`.
 */

/** The side of main's workspace the area draws on. */
export type FileAreaSide = "left" | "right";

export interface FileAreaState {
  /** The tile keys of the area's tabs, in order. */
  tabs: readonly string[];
  /** The tab it shows, one of `tabs`; null while it holds none. */
  active: string | null;
  /** Main's share (0..1) of the row main and the area split, as the divider was last dragged; null
   *  until it is, which opens the area at 40% of the row. */
  split: number | null;
  /** The side of main the area sits on. */
  side: FileAreaSide;
  /** Hidden: it keeps its tabs, and draws nothing. Never true while it holds none. */
  hidden: boolean;
}

export const EMPTY_FILE_AREA: FileAreaState = {
  tabs: [],
  active: null,
  split: null,
  side: "left",
  hidden: false,
};

/** Main's share of the row while the area opens at 40% of it. */
export const FILE_AREA_DEFAULT_SPLIT = 0.6;

/** `area` on `side` of main; its width is kept. */
export function sideOfFileArea(area: FileAreaState, side: FileAreaSide): FileAreaState {
  return area.side === side ? area : { ...area, side };
}

/** Whether the area is open: it holds a tab. */
export function isFileAreaOpen(area: FileAreaState): boolean {
  return area.tabs.length > 0;
}

/** Whether the area draws: it is open and not hidden. With no workspace open it fills main, so
 *  hiding it does nothing there (`noWorkspace`). */
export function isFileAreaShown(area: FileAreaState, noWorkspace: boolean): boolean {
  return isFileAreaOpen(area) && (!area.hidden || noWorkspace);
}

/** `area` hidden (or shown again), its tabs kept. An area with no tab has nothing to hide. */
export function hideInFileArea(area: FileAreaState, hidden: boolean): FileAreaState {
  const next = hidden && isFileAreaOpen(area);
  return area.hidden === next ? area : { ...area, hidden: next };
}

/** `area` with `key` shown: activated where it is a tab already, else added after the shown tab.
 *  Opening a file shows a hidden area. */
export function openInFileArea(area: FileAreaState, key: string): FileAreaState {
  if (area.tabs.includes(key))
    return area.active === key && !area.hidden ? area : { ...area, active: key, hidden: false };
  const at = area.active === null ? area.tabs.length : area.tabs.indexOf(area.active) + 1;
  return {
    ...area,
    tabs: [...area.tabs.slice(0, at), key, ...area.tabs.slice(at)],
    active: key,
    hidden: false,
  };
}

/** `area` with `key` shown at `index` (clamped), as a closed tab comes back; activated where it is
 *  a tab already. */
export function restoreInFileArea(area: FileAreaState, key: string, index: number): FileAreaState {
  if (area.tabs.includes(key)) return openInFileArea(area, key);
  const at = Math.max(0, Math.min(index, area.tabs.length));
  return {
    ...area,
    tabs: [...area.tabs.slice(0, at), key, ...area.tabs.slice(at)],
    active: key,
    hidden: false,
  };
}

/** `area` with `key`'s tab closed. A shown tab hands over to its left neighbour, else its right;
 *  the last tab leaves the area closed, its width kept. */
export function closeInFileArea(area: FileAreaState, key: string): FileAreaState {
  const index = area.tabs.indexOf(key);
  if (index < 0) return area;
  const tabs = area.tabs.filter((tab) => tab !== key);
  const hidden = area.hidden && tabs.length > 0;
  if (area.active !== key) return { ...area, tabs, hidden };
  const next = tabs[index - 1] ?? tabs[index] ?? null;
  return { ...area, tabs, active: next, hidden };
}

/** `area` showing `key`, one of its tabs. */
export function activateInFileArea(area: FileAreaState, key: string): FileAreaState {
  return area.tabs.includes(key) && area.active !== key ? { ...area, active: key } : area;
}

/** `area` with the tab `key` moved to place `to` (clamped), its shown tab kept. */
export function moveInFileArea(area: FileAreaState, key: string, to: number): FileAreaState {
  const from = area.tabs.indexOf(key);
  if (from < 0) return area;
  const rest = area.tabs.filter((tab) => tab !== key);
  const at = Math.max(0, Math.min(to, rest.length));
  if (at === from) return area;
  return { ...area, tabs: [...rest.slice(0, at), key, ...rest.slice(at)] };
}

/** A saved `fileArea` as the store keeps it: string tabs once each, a shown tab among them (the
 *  first when the saved one is not), a split inside (0, 1), a side (the left when the save has
 *  none, as a window saved before the area could move), and hidden only while it holds a tab;
 *  anything else reads as empty. */
export function sanitizeFileArea(saved: unknown): FileAreaState {
  if (saved === null || typeof saved !== "object" || Array.isArray(saved)) return EMPTY_FILE_AREA;
  const raw = saved as {
    tabs?: unknown;
    active?: unknown;
    split?: unknown;
    side?: unknown;
    hidden?: unknown;
  };
  const tabs = Array.isArray(raw.tabs)
    ? [...new Set(raw.tabs.filter((tab): tab is string => typeof tab === "string" && !!tab))]
    : [];
  const active =
    typeof raw.active === "string" && tabs.includes(raw.active) ? raw.active : (tabs[0] ?? null);
  const split =
    typeof raw.split === "number" && Number.isFinite(raw.split) && raw.split > 0 && raw.split < 1
      ? raw.split
      : null;
  const side: FileAreaSide = raw.side === "right" ? "right" : "left";
  return { tabs, active, split, side, hidden: raw.hidden === true && tabs.length > 0 };
}
