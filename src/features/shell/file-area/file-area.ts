// SPDX-License-Identifier: MIT
/**
 * The file area's actions: a nav file click opens its file here, beside main's
 * workspace (on its left until moved), a tab closes by the area's rules, ⌘W closes the shown tab while focus is in the
 * area, and ⇧⌘T brings back a tab the area closed when that is what closed last. Each writes the
 * window's `fileArea` (`file-area-state.ts`) and saves it with the window; none touches a layout
 * tree, a group file or layout undo, so a workspace never holds the area.
 *
 * The area is drawn by `file-area-region.tsx`, one tile of the existing file viewer and its tab
 * bar.
 */
import { isMainSlot } from "@/features/viewer/lib/terminal-column";
import { confirmEnd } from "@/features/viewer/lib/terminal-close";
import { carryTileFileDirty } from "@/features/viewer/lib/tile-dirty-guard";
import {
  carryTileFileEditing,
  isTileFileEditingInAnyCopy,
  type FileCopy,
} from "@/features/viewer/lib/tile-file-edit";
import {
  fileTileKeyOf,
  forgetFileTileState,
  hiddenWorkspaceHolding,
  isKeyInTiles,
  openFileInTiles,
  openKeyInTiles,
  refocusTileCell,
  setLayoutRestoredListener,
  teamFileKeyOfPrivate,
  tileKeysOn,
} from "@/features/viewer/lib/tile-key-actions";
import {
  setTilePrivateOverride,
  showTilePrivateVersion,
} from "@/features/viewer/lib/tile-private-override";
import { targetOfScope } from "@/features/viewer/lib/tile-scope";
import { privateFile } from "@/shared/lib/private-file";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import {
  activateInFileArea,
  closeInFileArea,
  hideInFileArea,
  isFileAreaOpen,
  moveInFileArea,
  openInFileArea,
  restoreInFileArea,
  sideOfFileArea,
  type FileAreaSide,
  type FileAreaState,
} from "@/shared/stores/file-area-state";
import { useFileAreaExpand } from "@/shared/stores/file-area-expand";
import { closedOf } from "@/shared/stores/layout-store-client";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useUiStore } from "@/shared/stores/ui-store";
import { focusSatelliteHolding, useViewerStore } from "@/shared/stores/viewer-store";
import { beforeClose, type CloseResult } from "@/shared/tiling/tile-before-close";
import { tileKindOf } from "@/shared/tiling/tile-kinds";
import { itemKeyOfTileTab } from "@/shared/windows/tile-tab-item";

/** The area's one tile: the cell its tabs are kept under in the tile host it draws. */
export const FILE_AREA_CELL = "file-area";

/** The attribute the area's region carries, so focus inside it is found. */
export const FILE_AREA_ATTR = "data-file-area";

/** The attribute the hidden area's "‹n› tabs" button carries, so a dragged tile finds it. */
export const FILE_AREA_SHOW_ATTR = "data-file-area-show";

/** The label of the area's tab list, in the title bar's cell over the area. */
export const FILE_TABS_LABEL = "Open files";

/** The area's tab bar as drawn: in the title bar's cell over it, else (no cell) above its body. */
export function fileAreaBarEl(): HTMLElement | null {
  const list = document.querySelector(`[role="tablist"][aria-label="${FILE_TABS_LABEL}"]`);
  return (
    list?.closest<HTMLElement>("[data-testid='tile-tab-bar']") ??
    document.querySelector<HTMLElement>(
      `[${FILE_AREA_ATTR}] [data-tile-body][data-tile-shown="true"] [data-testid='tile-tab-bar']`,
    )
  );
}

/** The pill of the area's tab `key`, in its bar. */
export function fileAreaPillEl(key: string): HTMLElement | null {
  return (
    fileAreaBarEl()?.querySelector<HTMLElement>(
      `[data-tile-tab="${CSS.escape(key)}"] [role="tab"]`,
    ) ?? null
  );
}

/** How many frames a focus move waits for the area's tab to mount. */
const FOCUS_FRAMES = 3;

const areaNow = (): FileAreaState => useViewerStore.getState().fileArea;

/** Writes `next` as the window's file area and saves it with the window. */
function write(next: FileAreaState): void {
  if (next === areaNow()) return;
  useViewerStore.setState({ fileArea: next });
  useViewerStore.getState().persistState();
}

/** The title bar's cell over the area, which holds its tabs, while it is drawn. */
const tabsCell = (): HTMLElement | null => useUiStore.getState().topRowFileTabsSlot;

/** Whether keyboard focus is inside the file area, its tabs in the top row included. */
export function isFocusInFileArea(): boolean {
  const active = document.activeElement;
  return (
    active instanceof Element &&
    (active.closest(`[${FILE_AREA_ATTR}]`) !== null || !!tabsCell()?.contains(active))
  );
}

/** Focuses the area's shown tab once it has mounted, trying a few frames: in the top row's cell,
 *  else (before that cell draws) in the area's own bar. */
function focusFileArea(frames = FOCUS_FRAMES): void {
  requestAnimationFrame(() => {
    const tab =
      tabsCell()?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
      document.querySelector<HTMLElement>(
        `[${FILE_AREA_ATTR}] [data-tile-body][data-tile-shown="true"] [data-tile-frame="${FILE_AREA_CELL}"] [role="tab"][aria-selected="true"]`,
      );
    if (tab) tab.focus();
    else if (frames > 1) focusFileArea(frames - 1);
  });
}

/**
 * A nav file click: opens `filePath` of `teamKey` in the file area and focuses it. A file that is a
 * tab here already shows; one a tile on screen holds (main's workspace, a slot area's) is
 * focused there, as every open of a file already open is; any other opens here: the area opens
 * with its first tab, or the file becomes a new tab after the shown one. A file only a workspace
 * off screen holds opens here too, and its tab says where else it is (`hiddenWorkspaceHolding`);
 * main never switches. With no workspace open the area fills main. A file another window holds
 * is focused there, as every open does. False when the area doesn't take nav opens (the tiles
 * keys or main's slot are off) or the file has no tile key, so the caller opens it as today.
 */
export function openNavFileInFileArea(
  teamKey: string,
  filePath: string,
  scratch?: { replacesTeam: boolean },
): boolean {
  if (!tileKeysOn() || !isMainSlot(useViewerStore.getState())) return false;
  const mine = privateFile(filePath);
  const contentRoot = scratch?.replacesTeam ? mine?.contentRoot : null;
  if (mine && !contentRoot) return false;
  const key = contentRoot
    ? teamFileKeyOfPrivate(teamKey, filePath, contentRoot)
    : fileTileKeyOf(teamKey, filePath);
  if (key === null) return false;
  const item = itemKeyOfTileTab(teamKey, key);
  if (item && focusSatelliteHolding(teamKey, item.id)) return true;
  const isTab = areaNow().tabs.includes(key);
  if (!isTab && isKeyInTiles(teamKey, key) && openFileInTiles(teamKey, filePath, scratch))
    return true;
  // A file not open anywhere starts clean, as a tile's open does.
  if (!isTab && !isKeyInTiles(teamKey, key) && !hiddenWorkspaceHolding(teamKey, key))
    forgetFileTileState(key, "area");
  if (!isTileFileEditingInAnyCopy(key)) {
    if (contentRoot) setTilePrivateOverride(key, { path: filePath, contentRoot, shown: true });
    else showTilePrivateVersion(key, false);
  }
  write(openInFileArea(areaNow(), key));
  focusFileArea();
  return true;
}

/**
 * A page that opens in the file area (Agents, Settings, a machine's settings): `key`, its page tile
 * key, shows here, with the keyboard moving to it when `focus` says so. A page that is a tab
 * shows; one a tile on screen holds is focused there, as every open of a tab already open is; any
 * other becomes a tab after the shown one. False when the area doesn't take it (the tiles keys are
 * off), so the caller opens it as today.
 */
export function openPageInFileArea(teamKey: string, key: string, focus: boolean): boolean {
  if (!tileKeysOn() || !isMainSlot(useViewerStore.getState())) return false;
  if (!areaNow().tabs.includes(key) && isKeyInTiles(teamKey, key))
    return openKeyInTiles(teamKey, key, { focus });
  write(openInFileArea(areaNow(), key));
  if (focus) focusFileArea();
  return true;
}

/** Show in ‹workspace›, from a tab's "Also open in" bar: main switches to workspace `workspaceId`
 *  of `teamKey`, which holds `key`, and the key's tab there shows and takes focus. */
export function showInWorkspace(teamKey: string, workspaceId: string, key: string): void {
  useViewerStore.getState().activateTrayWorkspace(teamKey, workspaceId);
  openKeyInTiles(teamKey, key);
}

/** Shows `key`, one of the area's tabs, and takes focus there: a pill pressed is the area's, and
 *  the tab it shows is where ⌘W and the focus edge belong, not wherever focus was before. */
export function activateFileAreaTab(key: string): void {
  write(activateInFileArea(areaNow(), key));
  focusFileArea();
}

/** Whether the active team has a workspace open: the area sits beside one, and only then hides. */
function hasWorkspace(): boolean {
  const teamKey = getActiveTeamKey();
  return !!teamKey && (useViewerStore.getState().workspaces[teamKey]?.length ?? 0) > 0;
}

/** Hides the area, keeping its tabs, or shows it again; focus follows, back to main's tile when
 *  it was in the area, else to the area's shown tab. False (nothing changes) with no workspace
 *  open, or no tab to hide. ⌥⌘B, the hide button and the "‹n› tabs" button. */
export function setFileAreaHidden(hidden: boolean): boolean {
  const area = areaNow();
  if (!isFileAreaOpen(area) || (hidden && !hasWorkspace())) return false;
  const hadFocus = isFocusInFileArea();
  write(hideInFileArea(area, hidden));
  if (!hidden) focusFileArea();
  else if (hadFocus) refocusMain();
  return true;
}

/** Expands the area to fill main's row, or restores it: the one expand key's (⇧⌘M) action while
 *  focus is in the area, and the header's box button. False (nothing changes) unless the area
 *  shows beside a workspace, which is all there is to give its room to. */
export function toggleFileAreaExpanded(): boolean {
  const area = areaNow();
  if (!isFileAreaOpen(area) || area.hidden || !hasWorkspace()) return false;
  const { expanded, set } = useFileAreaExpand.getState();
  set(!expanded);
  return true;
}

/** ⌥⌘B: hides the area while it shows, shows it while it is hidden. */
export function toggleFileArea(): boolean {
  return setFileAreaHidden(!areaNow().hidden);
}

/** Keeps main's share of the row main and the area split, as the divider was dragged. */
export function setFileAreaSplit(split: number): void {
  const area = areaNow();
  if (area.split !== split) write({ ...area, split });
}

/** Moves the area to `side` of main, its width and tabs kept. */
export function setFileAreaSide(side: FileAreaSide): void {
  const area = areaNow();
  const next = sideOfFileArea(area, side);
  if (next !== area) write(next);
}

/** Back to the default width, 40% of the row. */
export function resetFileAreaWidth(): void {
  const area = areaNow();
  if (area.split !== null) write({ ...area, split: null });
}

/** Closes the area: every tab goes, and the first closes ask about unsaved edits as a tab's
 *  close does. Stops at the first tab that stays open. */
export async function closeFileArea(): Promise<void> {
  for (const key of [...areaNow().tabs]) {
    const result = await closeFileAreaTab(key);
    if (!result.closed) return;
  }
}

/** Where main's closed list stood when a tab of the area closed: its group file, and the entry
 *  last in it then. */
interface MainMark {
  target: string;
  last: string;
}

/** A tab the area closed, for ⇧⌘T: its key, its place, and main's list then. */
interface ClosedTab {
  key: string;
  index: number;
  main: MainMark;
}

/** What the area closed, newest last. Window-local and never saved. */
let closedTabs: ClosedTab[] = [];

/** Main's closed list as it stands now, for the active team's foreground. */
function mainMark(): MainMark {
  const teamKey = getActiveTeamKey();
  const target = teamKey ? targetOfScope(useViewerStore.getState(), teamKey) : null;
  const list = target ? closedOf(target) : [];
  return { target: JSON.stringify(target), last: JSON.stringify(list.at(-1) ?? null) };
}

/**
 * Closes `key`'s tab after the close checks (unsaved edits ask first). A shown tab hands over to
 * its left neighbour, else its right. The last tab closes the area: main takes its whole width
 * again and focus goes back to the workspace tile focused before the area took it. Remembered
 * for ⇧⌘T. Resolves the close's result.
 */
export async function closeFileAreaTab(key: string): Promise<CloseResult> {
  const asked = await beforeClose([key], { ask: confirmEnd, inArea: true });
  if (!asked.closed) return asked;
  const area = areaNow();
  const index = area.tabs.indexOf(key);
  if (index < 0) return asked;
  const hadFocus = isFocusInFileArea();
  closedTabs.push({ key, index, main: mainMark() });
  const next = closeInFileArea(area, key);
  write(next);
  const teamKey = getActiveTeamKey();
  if (!isKeyInTiles(teamKey, key) && !hiddenWorkspaceHolding(teamKey, key))
    forgetFileTileState(key, "area");
  if (!isFileAreaOpen(next)) refocusMain();
  else if (hadFocus) focusFileArea();
  return asked;
}

/** Focus back on main's workspace tile focused before the area took it. */
function refocusMain(): void {
  const teamKey = getActiveTeamKey();
  if (!teamKey) return;
  const { focused, last } = focusOfTeam(useTileFocus.getState().byTeam, teamKey);
  const cell = focused ?? last;
  if (cell) refocusTileCell(teamKey, cell);
}

/** ⌘W with focus in the file area: closes its shown tab. False with focus elsewhere. */
export function closeFocusedFileAreaTab(): boolean {
  const { active } = areaNow();
  if (!active || !isFocusInFileArea()) return false;
  void closeFileAreaTab(active);
  return true;
}

/**
 * ⇧⌘T: reopens the tab the area closed last, at its place, opening the area if it closed with
 * it, and focuses it, when that is what closed last: main's foreground has closed nothing since.
 * False otherwise, so main's reopen runs.
 */
export function reopenFileAreaTab(): boolean {
  const last = closedTabs.at(-1);
  if (!last) return false;
  const now = mainMark();
  if (now.target === last.main.target && now.last !== last.main.last) return false;
  closedTabs = closedTabs.slice(0, -1);
  write(restoreInFileArea(areaNow(), last.key, last.index));
  focusFileArea();
  return true;
}

/** The key of the file the area shows while focus is in it, or null: ⌘F, ⌘E and ⌘⇧E act on it. */
export function focusedFileAreaKey(): string | null {
  const { active } = areaNow();
  return active && isFocusInFileArea() && tileKindOf(active) === "file" ? active : null;
}

/** Moves the area's tab `key` to place `to`, as a tab dragged along the strip lands. */
export function reorderFileAreaTab(key: string, to: number): void {
  write(moveInFileArea(areaNow(), key, to));
}

/** Files a send or a drag moved between the area and a workspace's tiles, so the step's undo and
 *  redo put each back where it was (`reconcileMoved`). Window-local and never saved. */
const moved = new Set<string>();

/** An undo or a redo changed which tab keys the tiles hold: a moved file the tiles lost comes
 *  back to the area as its shown tab, which opens the area if it closed; one they got back leaves
 *  it. */
function reconcileMoved(
  _teamKey: string,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
): void {
  for (const key of before) {
    if (after.has(key) || !moved.has(key) || areaNow().tabs.includes(key)) continue;
    write(restoreInFileArea(areaNow(), key, areaNow().tabs.length));
  }
  for (const key of after) {
    if (before.has(key) || !moved.has(key) || !areaNow().tabs.includes(key)) continue;
    write(closeInFileArea(areaNow(), key));
  }
}

/** Remembers that the tab `key` moved between the area and a workspace, for its step's undo. */
function markMoved(key: string): void {
  if (moved.size === 0) setLayoutRestoredListener(reconcileMoved);
  moved.add(key);
}

/** A tab that moves between the area and the tiles takes its edit mode and unsaved mark to the
 *  copy it lands in. A landing copy that already edits, or is already unsaved, keeps its own mark
 *  and the moved one joins it, so no unsaved text is left unguarded. */
function carryFileCopyState(key: string, from: FileCopy, to: FileCopy): void {
  carryTileFileEditing(key, from, to);
  carryTileFileDirty(key, from, to);
}

/** The area's tab `key` leaves it for a workspace's tiles: no close checks, since the file goes
 *  on, with its edits, where it lands. The area closes with its last tab. */
export function sendFileAreaTabAway(key: string): void {
  carryFileCopyState(key, "area", "tiles");
  markMoved(key);
  write(closeInFileArea(areaNow(), key));
}

/** A tab of a workspace's tiles joins the area at place `at`, shown and focused there; it opens
 *  the area if it was closed. */
export function takeTabIntoFileArea(key: string, at: number = areaNow().tabs.length): void {
  carryFileCopyState(key, "tiles", "area");
  markMoved(key);
  write(restoreInFileArea(areaNow(), key, at));
  focusFileArea();
}

/** Forgets what the area closed, so each test starts with nothing to reopen. */
export function resetFileAreaForTests(): void {
  closedTabs = [];
  useFileAreaExpand.getState().set(false);
  moved.clear();
  setLayoutRestoredListener(null);
}
