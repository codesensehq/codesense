// SPDX-License-Identifier: MIT
/**
 * What the tile keys do with the tiles flag on: move focus to the tile beside, move the shown tab
 * into the tile beside or off into its own, pick, step and reorder tabs, close the shown tab
 * (⌘W) and reopen what closed last (⇧⌘T) where it was. Each runs one of the kit's pure ops
 * (`tile-keys.ts`) on the tree the tile host shows and the window's cell tabs, commits the result
 * in one place, and records the change once for layout undo. What closed is kept in the layout's
 * group file (`closedOf`), saved in the same commit as the close and its reopen.
 *
 * Each action returns whether it handled the key. False means the key is not a tile key here:
 * the flag is off, or the active team shows no tile, or focus is on a workspace's own tabs. Its
 * caller then runs today's action, so with the flag off every key does what it did before.
 */
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { privateFile } from "@/shared/lib/private-file";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { namedWorkspaceById } from "@/shared/stores/named-workspaces";
import { workspaceDisplayLabel } from "@/shared/lib/worktree";
import { closedOf, saveLayout, whenPlaced } from "@/shared/stores/layout-store-client";
import {
  groupNamesOf,
  isDefaultGroupName,
  isGroupLocked,
  lockedReason,
  renamesOf,
  tileGroupNameProblem,
  useTileGroupNames,
} from "@/features/viewer/lib/tile-group-names";
import { useOrgStore } from "@/shared/stores/org-store";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { useTileExpand } from "@/shared/stores/tile-expand";
import { tileViewZoomOf, type TileViewMode } from "@/shared/tiling/tile-view-zoom";
import {
  focusSatelliteHolding,
  satelliteHolds,
  selectScopeTileRoot,
  selectWorkspaceTabs,
  useViewerStore,
  type ViewerState,
  type Workspace,
} from "@/shared/stores/viewer-store";
import type { LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import { restoreLayout } from "@/shared/tiling/layout-restore";
import {
  nextLayoutRedo,
  nextLayoutUndo,
  rebaseLayoutUndo,
  recordLayoutChange,
  redoLayoutChange,
  sameAreas,
  sameView,
  undoLayoutChange,
  type LayoutActor,
  type LayoutSnapshot,
} from "@/shared/tiling/layout-undo";
import {
  appendLeaf,
  arrangementsFor,
  buildPresetTree,
  evenSizes,
  findLeafPath,
  isArrangedAs,
  leafWorkspaceIds,
  presetOfTree,
  type LayoutPreset,
  type MosaicNode,
} from "@/shared/tiling/mosaic-tree";
import { beforeClose, CLOSED, type CloseResult } from "@/shared/tiling/tile-before-close";
import {
  closeKey,
  closeTile,
  isMinimizedEntry,
  leafRects,
  moveGroupToward,
  moveTabToward,
  pickTab,
  placeKey,
  reopenClosed,
  shiftTab,
  stepTab,
  tileNeighbour,
  type ClosedEntry,
  type TileClose,
  type TileDirection,
  type TileLayout,
  type TileRename,
} from "@/shared/tiling/tile-keys";
import { parseTileRef, tileKeyOf, tileKindOf } from "@/shared/tiling/tile-kinds";
import { dropAt } from "@/shared/tiling/tile-drops";
import { spanToward } from "@/shared/tiling/span";
import { narrowsUnderFloor } from "@/shared/tiling/width-solver";
import {
  activateTab,
  openTab,
  replaceTab,
  tabsOf,
  withCell,
  type CellTabsMap,
} from "@/shared/tiling/tile-tabs";
import type { TileEdgeSide } from "@/shared/tiling/zones";
import { itemKeyOfTileTab } from "@/shared/windows/tile-tab-item";
import { tabFaceOfKey } from "@/features/viewer/components/tile-tab-faces";
import { deferOrigin, inAgentsOwnTile, mayTakeFocus, unasked } from "@/shared/lib/unasked-focus";

import { switchContext } from "./context-switch";
import {
  currentActivationGeneration,
  focusActiveWorkspaceTerminal,
  focusWorkspaceTerminal,
} from "./focus-cascade";
import { isTileFileDirty, setTileFileDirty } from "./tile-dirty-guard";
import { setTileFileChange } from "./tile-file-change";
import { forgetPageHistory, movePageHistory } from "./tile-page-history";
import {
  focusedScopeId,
  isWorkspaceScopeId,
  resolveScope,
  scopeHoldingCell,
  targetOfScope,
  teamOfScope,
  undoKeyOf,
  type TileScopeId,
} from "./tile-scope";
import {
  coveredBy,
  giveBackOf,
  popSpanStep,
  pushSpanStep,
  releaseStaleSpans,
  spanStepsOf,
  type CoveredGroup,
  type SpanStep,
} from "./tile-span-stack";
import { isTileFileEditingInAnyCopy, setTileFileEditing, type FileCopy } from "./tile-file-edit";
import { closeTileFilePanels } from "./tile-file-panels";
import { sideDropOf } from "./tile-menu-drop";
import { pinTilePreview, placePreviewKey, setTilePreview, tilePreviews } from "./tile-preview";
import { setTilePrivateOverride, showTilePrivateVersion } from "./tile-private-override";
import { confirmEnd } from "./terminal-close";
import { reopenFoldedTab } from "./terminal-tab-keys";
import { closeTileTab, isTerminalTileKey, NOT_HELD } from "./tile-terminal-close";
import { flashBlockedNav } from "./blocked-nav-cue";

// The keys read the flag themselves rather than through `hosted-frame`'s read: every module that
// records layout undo awaits `tilesEnabled()` in its own code (`tiles-flag.guard.test.ts`).
let flag = false;
let read: Promise<boolean> | null = null;

/** Reads the tiles flag for the tile keys. The tile host mount awaits this before it mounts, so
 *  no key reaches a tile with the flag unread. */
export function readTileKeysFlag(): Promise<boolean> {
  read ??= (async () => {
    try {
      flag = await tilesEnabled();
    } catch {
      flag = false;
    }
    return flag;
  })();
  return read;
}

/** Whether the tile keys are on: the flag as read, off until then. */
export function tileKeysOn(): boolean {
  void readTileKeysFlag();
  return flag;
}

/** Forgets the read flag, so each test starts from off. */
export function resetTileKeysForTests(): void {
  flag = false;
  read = null;
}

type Cells = TileLayout["cells"];

/** One scope's tiles as the keys see them (`tile-scope.ts`): the active team's by default. */
interface KeyScope {
  /** The scope the tree is: focus, expand and undo are kept by it. */
  id: TileScopeId;
  /** The team it belongs to: its cell tabs, workspaces and files are the team's. */
  teamKey: string;
  /** The key layout undo and the closed list hold the layout by. */
  layoutKey: string;
  layout: TileLayout;
  /** The workspace leaves: their terminals are the workspace's own. */
  workspaces: ReadonlySet<string>;
  /** The groups an open with no target never lands in (`takesOpens` false): a workspace's own
   *  tile by default, so an open never covers its terminals unless aimed there. */
  noOpens: ReadonlySet<string>;
  /** The focused tile, or null when focus is not on one of the tree. */
  focused: string | null;
}

/** The key layout undo and the closed list hold scope `scopeId`'s layout by: a team's
 *  foreground, its rail's when a rail is active (`undoKeyOf`). A drop or any other tile op records
 *  its step under this key. */
export function layoutUndoKeyOf(scopeId: TileScopeId): string {
  return undoKeyOf(useViewerStore.getState(), scopeId);
}

/** Scope `scopeId`'s tiles as they are now: the tree the tile host shows and its team's cell
 *  tabs. */
export function tileLayoutOf(scopeId: TileScopeId): TileLayout {
  return {
    tree: selectScopeTileRoot(useViewerStore.getState(), scopeId),
    cells: cellsOfTeam(useTileCellTabs.getState().byTeam, teamOfScope(scopeId)),
  };
}

/** Whether a tree's `leaves` hold a tile group: a leaf that is none of the team's `workspaces`. A
 *  tree of workspaces alone keeps today's keys. */
function holdsTileGroup(leaves: readonly string[], workspaces: ReadonlySet<string>): boolean {
  return leaves.some((leaf) => !workspaces.has(leaf));
}

/** `teamKey`'s workspace leaves: their tabs are the workspace's own, so no tile tab joins one. */
export function workspaceLeavesOf(teamKey: string): ReadonlySet<string> {
  return new Set((useViewerStore.getState().workspaces[teamKey] ?? []).map((w) => w.id));
}

/** The layout the keys act on, or null when they don't. Only a tree that holds a tile: a tree of
 *  workspaces alone, or none, keeps today's keys; `anyTree` lifts that for ⇧⌘T, which can reopen
 *  the last tile closed into either, and `empty` lifts it for no tree at all, where an open
 *  seeds the first tile. */
function scopeOf(
  scopeId: TileScopeId = focusedScopeId(),
  { anyTree = false, empty = false, workspacesOnly = false } = {},
): KeyScope | null {
  if (!tileKeysOn() || !scopeId) return null;
  const s = useViewerStore.getState();
  const scope = resolveScope(s, scopeId);
  if (!scope) return null;
  const { teamKey } = scope;
  const tree = selectScopeTileRoot(s, scopeId);
  const seed = empty && !tree;
  if (!tree && !anyTree && !seed) return null;
  const leaves = leafWorkspaceIds(tree);
  const workspaces = workspaceLeavesOf(teamKey);
  if (!anyTree && !seed && !workspacesOnly && !holdsTileGroup(leaves, workspaces)) return null;
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  // The tile-focus store first: it is the one source of truth, fed by focus, by a press into any
  // tile and by a frame's press (`tile-focus-feed.ts`), and it draws the focus edge. A press that
  // takes no keyboard focus leaves the keyboard in the tile focused before, so the keyboard alone
  // would act on that one. Keyboard focus answers only where the store names no tile here.
  const candidates = [
    focusOfTeam(useTileFocus.getState().byTeam, scopeId).focused,
    focusedCellInDom(cells),
    s.activeWorkspace?.[teamKey] ?? null,
  ];
  return {
    id: scopeId,
    teamKey,
    layoutKey: undoKeyOf(s, scopeId),
    layout: { tree, cells },
    workspaces,
    noOpens: groupsTakingNoOpens(workspaces),
    focused: candidates.find((c): c is string => !!c && leaves.includes(c)) ?? null,
  };
}

/** The groups of a tree whose `takesOpens` is false: an open with no target passes them over.
 *  A workspace's own tile defaults to false; every other group takes opens. */
function groupsTakingNoOpens(workspaces: ReadonlySet<string>): ReadonlySet<string> {
  return workspaces;
}

/** Whether the tile keys have a tile group to act on in the scope they act in: tiles are on and
 *  its tree holds a group, not only workspaces. A workspace key's gate reads it, so a key works
 *  with tile groups alone on screen, before any workspace is open. */
export function tilesOnScreen(): boolean {
  const scopeId = focusedScopeId();
  if (!tileKeysOn() || !scopeId) return false;
  const s = useViewerStore.getState();
  const scope = resolveScope(s, scopeId);
  if (!scope) return false;
  // As `scopeOf` asks it, without building the scope the keys act on.
  return holdsTileGroup(
    leafWorkspaceIds(selectScopeTileRoot(s, scopeId)),
    workspaceLeavesOf(scope.teamKey),
  );
}

/** The tile the keys act on in `scopeId` (the active team by default): the one holding keyboard
 *  focus, else the tile-focus store's, else the active workspace's leaf. A workspace leaf can be
 *  it. Null with the flag off, no tile on screen, or none of those in the tree. */
export function focusedTileOf(scopeId: TileScopeId = focusedScopeId()): string | null {
  return scopeOf(scopeId)?.focused ?? null;
}

/** The focused tile of `scopeId` (the active team by default) when it is a tile with tabs of its
 *  own, not a workspace: where ⌘D splits and ⌥⇧⌘N opens + New tab. Null with the flag off, no
 *  tile on screen, or focus on a workspace. */
export function focusedTabTileOf(scopeId: TileScopeId = focusedScopeId()): string | null {
  return focusedTile(scopeOf(scopeId));
}

/** The tile with tabs of its own that an action run from outside the tiles (the command palette)
 *  acts on: the focused one, else the newest focused before focus left the tiles that is still
 *  such a tile. Null with the flag off, no tile on screen, or no such tile focused yet. */
export function actingTabTileOf(scopeId: TileScopeId = focusedScopeId()): string | null {
  const scope = scopeOf(scopeId);
  if (!scope) return null;
  const focused = focusedTile(scope);
  if (focused) return focused;
  const leaves = leafWorkspaceIds(scope.layout.tree);
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, scope.id);
  return recent.find((c) => leaves.includes(c) && !scope.workspaces.has(c)) ?? null;
}

/** The cell of the tile frame or body that holds keyboard focus, or null. */
function focusedCellInDom(cells: TileLayout["cells"]): string | null {
  const active = typeof document === "undefined" ? null : document.activeElement;
  const frame = active?.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame;
  if (frame) return frame;
  const body = active?.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
  if (!body) return null;
  for (const [cell, tabs] of cells) if (tabs.keys.includes(body)) return cell;
  return body;
}

/** The scope ⇧⌘M acts in: the tree holding the cell that has keyboard focus, else the focused
 *  area's when it holds a focused tile, else the tree whose tile the tile-focus store holds focused,
 *  else a tree with a tile expanded (so a second press restores it). A press in a tile body leaves
 *  no slot area focused (the body is no stop), so the scope alone falls back to the team's tree and
 *  misses a group in a workspace's own tree. */
function scopeOfFocusedCell(): TileScopeId {
  const scopeId = focusedScopeId();
  const teamKey = teamOfScope(scopeId);
  const state = useViewerStore.getState();
  // The tile-focus store first, as `scopeOf` reads it: the focus edge and the keys name one tile.
  if (focusOfTeam(useTileFocus.getState().byTeam, scopeId).focused) return scopeId;
  const scopes = scopesOfTeam(teamKey);
  const focused = scopes.find((id) => focusOfTeam(useTileFocus.getState().byTeam, id).focused);
  if (focused) return focused;
  const cell = focusedCellInDom(cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey));
  if (cell) return scopeHoldingCell(state, teamKey, cell);
  const expanded = scopes.find((id) => useTileExpand.getState().byTeam[id]);
  return expanded ?? scopeId;
}

/** The focused tile when it is a tile with tabs of its own (not a workspace). */
function focusedTile(scope: KeyScope | null): string | null {
  return scope?.focused && !scope.workspaces.has(scope.focused) ? scope.focused : null;
}

function snapshot(scope: KeyScope, layout: TileLayout): LayoutSnapshot {
  const tabs: Record<string, readonly string[]> = {};
  for (const leaf of leafWorkspaceIds(layout.tree)) tabs[leaf] = tabsOf(layout.cells, leaf).keys;
  // The view as it shows over `layout`: one whose cell left, or that hides nothing there, ends.
  const view = useTileExpand.getState().byTeam[scope.id];
  const shown = view && tileViewZoomOf(layout.tree, view.cell, view.mode) ? { view } : {};
  const renamed = renamesOf(scope.id, Object.keys(tabs));
  const names = Object.keys(renamed).length > 0 ? { names: renamed } : {};
  // A team's foreground holds which workspace each pane shows, so a pane change is a step too.
  const panes = scope.id === scope.teamKey ? paneBindings?.read(scope.teamKey) : undefined;
  const areas = panes && Object.keys(panes).length > 0 ? { areas: panes } : {};
  return { key: scope.layoutKey, tree: layout.tree, tabs, ...names, ...shown, ...areas };
}

/** What each pane shows, read and put back by the panes (`pane-workspaces`), which register it:
 *  this module imports none of them. */
interface PaneBindings {
  read(teamKey: string): Record<string, string>;
  apply(teamKey: string, areas: Readonly<Record<string, string>>): void;
}
let paneBindings: PaneBindings | null = null;

/** Registers what reads and puts back each pane's workspace for the layout undo. */
export function setPaneBindings(bindings: PaneBindings | null): void {
  paneBindings = bindings;
}

/** Who made a layout change, for the slot code that records a pane's opening through here. */
export type { LayoutActor };

/** Runs `change` (a pane opened or closed) as one layout undo step of `teamKey`'s foreground,
 *  by `by`. Returns what `change` returned. */
export function recordPaneChange<T>(teamKey: string, change: () => T, by: LayoutActor = PERSON): T {
  const scope = scopeOf(teamKey, { anyTree: true, empty: true });
  const before = scope ? snapshot(scope, scope.layout) : null;
  const result = change();
  const after = scopeOf(teamKey, { anyTree: true, empty: true });
  if (before && after) recordLayoutChange(before, snapshot(after, after.layout), by);
  return result;
}

const PERSON: LayoutActor = { kind: "person" };

/** The key of an undo's "Nothing to" reply on the status line. No "Layout changed · Undo" line
 *  follows a layout step any more (SV-TW-331): ⌥⌘Z and the group's ⋯ menu undo it. */
const LAYOUT_UNDO_LINE = "tiles-layout-undo";

/** Commits `next` over `scope`'s layout, with `closes` (closed-list ops) in the same commit,
 *  and unless `record` is false records it once for undo, by `by` (the person by default).
 *  False when the layout didn't change. */
function commit(
  scope: KeyScope,
  next: TileLayout,
  cause: LayoutCause,
  gesture?: KitOp,
  {
    record = true,
    closes = [],
    by = PERSON,
    spans = false,
    renamed = null,
    rebase = false,
  }: {
    record?: boolean;
    closes?: readonly KitOp[];
    by?: LayoutActor;
    spans?: boolean;
    /** The change renamed a tile (its namesake tab left): its name, lock and default follow. */
    renamed?: TileRename | null;
    /** Never recorded (a page changing in place, a shell's tab ending, a tab moved away): the
     *  undo steps are carried over it rather than cleared by it (`rebaseLayoutUndo`). */
    rebase?: boolean;
  } = {},
): boolean {
  const { layout, teamKey } = scope;
  // A change that isn't a span's gives a stale stack's covered groups back to the tree.
  if (!spans) next = withCovered(next, releaseStaleSpans(scope.id, next.tree));
  const store = useViewerStore.getState();
  const target = targetOfScope(store, scope.id);
  if (next.tree !== layout.tree) {
    if (target.kind === "foreground") {
      store.commitForegroundTileTree(target.teamKey, next.tree, cause, gesture, closes);
    } else if (target.kind === "workspace") {
      store.commitWorkspaceTileTree(target.workspaceKey, next.tree, cause, gesture, closes);
    }
  } else if (closes.length > 0) {
    saveLayout(target, layout.tree, cause, undefined, closes);
  }
  if (next.tree === layout.tree && next.cells === layout.cells) return false;
  // The step's before is the names as they were, before the rename moves them.
  // A change nobody records carries the steps over it only when there are steps to carry.
  const carries =
    rebase &&
    (nextLayoutUndo(scope.layoutKey) !== null || nextLayoutRedo(scope.layoutKey) !== null);
  const before = record || carries ? snapshot(scope, layout) : null;
  if (next.cells !== layout.cells) useTileCellTabs.getState().update(teamKey, () => next.cells);
  const names = useTileGroupNames.getState();
  if (renamed) names.rekey(scope.id, renamed.from, renamed.to);
  names.keepSeeds(scope.id, leafWorkspaceIds(next.tree));
  if (before) {
    const after = { ...snapshot(scope, next), ...(renamed ? { renamed } : {}) };
    if (record) recordLayoutChange(before, after, by);
    else rebaseLayoutUndo(before, after);
  }
  return true;
}

/**
 * Commits `next` as scope `scopeId`'s tiles, the cells and the tree in one step, and records it
 * once for layout undo under `layoutUndoKeyOf(teamKey)`. `gesture` is the one kit op the change is,
 * when it is one; the group file then gets that op, not a rebuild. Every tile op outside these
 * keys (a drop, a menu) commits through here. A tree of workspaces alone counts: an open joins a
 * workspace's tile as a tab there, and a drop or a menu moves it out. False with the flag off, no
 * tree, or nothing changed.
 */
export function commitTileLayout(
  scopeId: TileScopeId,
  next: TileLayout,
  cause: LayoutCause,
  gesture?: KitOp,
  renamed: TileRename | null = null,
): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  return !!scope && commit(scope, next, cause, gesture, { renamed });
}

/** Records the change from `before` to scope `scopeId`'s tiles as they are now as one layout undo
 *  step by `by` (the person by default), for a change committed elsewhere (a terminal opened
 *  into a tile, an agent's open). A tree of workspaces alone counts. False with the flag off or
 *  nothing changed. */
export function recordTileLayoutChange(
  scopeId: TileScopeId,
  before: TileLayout,
  by: LayoutActor = PERSON,
): boolean {
  const scope = scopeOf(scopeId, { anyTree: true });
  if (!scope) return false;
  return recordLayoutChange(snapshot(scope, before), snapshot(scope, scope.layout), by);
}

/** A divider released over scope `scopeId`'s tiles, or stepped by its arrow keys (`keyed`): the
 *  split at `path` ([] = root) takes `sizes`, saved once and, unless `record` is false, recorded
 *  once as one layout undo step. False with nothing recorded (not asked to, the flag off, no tile
 *  on screen, or the same sizes). */
export function resizeTileSplit(
  scopeId: TileScopeId,
  path: number[],
  sizes: number[],
  { record = true, keyed = false }: { record?: boolean; keyed?: boolean } = {},
): boolean {
  const before = tileLayoutOf(scopeId);
  const cause: LayoutCause = { gesture: keyed ? "sizes.divider" : "tile.resize" };
  const store = useViewerStore.getState();
  const target = targetOfScope(store, scopeId);
  if (target.kind === "foreground") {
    store.setForegroundNodeSizes(target.teamKey, path, sizes, cause);
  } else if (target.kind === "workspace") {
    store.setWorkspaceNodeSizes(target.workspaceKey, path, sizes, cause);
  } else return false;
  return record && recordTileLayoutChange(scopeId, before);
}

/**
 * Undoes `scopeId`'s last recorded tile layout change, the person's or an agent's: the step's
 * layout before goes back through the same commit a drop or a key makes, with nothing recorded
 * (the step moves to redo). With `redo`, the last undone step's layout after comes back the same
 * way (⌥⇧⌘Z). The one place a layout step is applied, for the status line's Undo and the keys.
 * When the layout drifted from what the step left, or nothing is recorded, nothing changes and
 * the status line says so. False when nothing was undone, and with the flag off or no tile on
 * screen.
 */
export function undoTileLayout(
  scopeId: TileScopeId = focusedScopeId(),
  { redo = false } = {},
): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true, anyTree: true });
  if (!scope) return false;
  const now = snapshot(scope, scope.layout);
  const step = (redo ? nextLayoutRedo : nextLayoutUndo)(now.key);
  const had = step !== null;
  const to = (redo ? redoLayoutChange : undoLayoutChange)(now);
  if (!to) {
    const none = redo ? "Nothing to redo" : "Nothing to undo";
    // A drifted layout cleared its steps: say why the step there was is gone.
    postStatusLine({
      key: LAYOUT_UNDO_LINE,
      kind: "info",
      text: had ? `${none}: the layout changed since` : none,
    });
    return false;
  }
  const back = restoreLayout(to, scope.layout);
  const cause: LayoutCause = { gesture: redo ? "layout.redo" : "layout.undo" };
  // A step that renamed a tile renames it back (or again): the group's name, lock and default go
  // with it, before the names below are put back.
  const renamed = step?.after.renamed;
  const flipped = renamed && !redo ? { from: renamed.to, to: renamed.from } : renamed;
  commit(scope, back, cause, undefined, { record: false, renamed: flipped ?? null });
  reopenFoldedTabs(scope.teamKey, scope.layout, back);
  layoutRestored?.(scope.teamKey, tabKeysOf(scope.layout), tabKeysOf(back));
  // A step that moved the active workspace (a workspace tile's close) moves it back.
  const store = useViewerStore.getState();
  if (to.active === null) store.clearActiveWorkspace(scope.teamKey);
  else if (to.active && store.activeWorkspace[scope.teamKey] !== to.active) {
    store.switchWorkspace(scope.teamKey, to.active);
  }
  // Renames are steps too: the names of the tiles the step touched come back with it.
  for (const cell of new Set([...leafWorkspaceIds(now.tree), ...leafWorkspaceIds(to.tree)])) {
    const was = now.names?.[cell] ?? null;
    const name = to.names?.[cell] ?? null;
    if (was !== name) useTileGroupNames.getState().set(scope.id, cell, name);
  }
  // Expand, full width and full height are steps too: their view comes back with the tree.
  if (!sameView(now.view, to.view)) useTileExpand.getState().show(scope.id, to.view ?? null);
  // A pane opened or closed is a step too: each pane's workspace comes back.
  if (!sameAreas(now.areas, to.areas)) paneBindings?.apply(scope.teamKey, to.areas ?? {});
  return true;
}

/** Every tab key the layout's tiles hold. */
function tabKeysOf(layout: TileLayout): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const leaf of leafWorkspaceIds(layout.tree)) {
    for (const key of tabsOf(layout.cells, leaf).keys) keys.add(key);
  }
  return keys;
}

/** What hears an undo or a redo put a layout back: the tab keys the tiles held before and after.
 *  The file area's, which keeps a file a send or a drag moved with its step. */
type LayoutRestored = (
  teamKey: string,
  before: ReadonlySet<string>,
  after: ReadonlySet<string>,
) => void;

let layoutRestored: LayoutRestored | null = null;

/** Installs what hears a layout step undone or redone (`file-area.ts`); null removes it. */
export function setLayoutRestoredListener(listener: LayoutRestored | null): void {
  layoutRestored = listener;
}

/** ⌥⇧⌘Z: redoes `scopeId`'s last undone layout step, as `undoTileLayout` undoes one. */
export function redoTileLayout(scopeId: TileScopeId = focusedScopeId()): boolean {
  return undoTileLayout(scopeId, { redo: true });
}

/**
 * ⇧⌘M with tiles on: expands `cell` (default: the focused one) of `scopeId`, a tile,
 * to fill the area, or restores when it is already expanded. A focused workspace leaf of a team's
 * tree takes no key (today's zoom runs); named (`cell`, its group's □) it is its terminals' group,
 * which expands as any group, as it does in the workspace's own tree. ⌃⇧⌘←/→
 * (`width`) make it span its row and ⌃⇧⌘↑/↓ (`height`) its column the same way (`tile-view-zoom.ts`). Nothing is
 * saved. False with the flag off or nothing to act on, so today's zoom runs; with nothing to hide
 * (one leaf for Expand) it does not claim ⇧⌘M either, and full width or height does nothing.
 */
export function toggleTileExpand(
  scopeId: TileScopeId = scopeOfFocusedCell(),
  cell?: string,
  mode: TileViewMode = "fill",
): boolean {
  const scope = scopeOf(scopeId, { anyTree: true });
  const target = cell ?? scope?.focused;
  if (!scope || !target || !leafWorkspaceIds(scope.layout.tree).includes(target)) return false;
  if (!cell && scope.workspaces.has(target) && !isWorkspaceScopeId(scope.id)) return false;
  const expand = useTileExpand.getState();
  const now = expand.byTeam[scope.id];
  const on = now?.cell === target && now.mode === mode;
  if (!on && !tileViewZoomOf(scope.layout.tree, target, mode)) return mode !== "fill";
  const before = snapshot(scope, scope.layout);
  expand.toggle(scope.id, target, mode);
  recordTileView(scope, before);
  // Focus stays in the leaf, and comes back to it on restore.
  focusCell(scope, target);
  return true;
}

/**
 * ⇧⌘M: expands the tile group that holds the focus, or restores it, as the group header's box
 * does: the same call, naming the group's cell. The focus may be on a tile of the team's tree, in
 * a workspace leaf's own terminals or chat, or anywhere in a workspace's own tree: the group is
 * the leaf of the team's tree that holds it, so the key never expands a cell inside the group.
 * A workspace shown in a slot area, whose own tree is the area's, expands the focused group of
 * that tree, the area's. ⌃⇧⌘ arrows (`mode`) span the row or column the same way. False with the
 * flag off, no tile on screen, or nothing to hide.
 */
export function toggleFocusedGroupExpand(mode: TileViewMode = "fill"): boolean {
  const scopeId = scopeOfFocusedCell();
  const teamKey = teamOfScope(scopeId);
  if (isWorkspaceScopeId(scopeId)) {
    const ws = resolveScope(useViewerStore.getState(), scopeId);
    if (!ws?.workspaceId) return false;
    const team = scopeOf(teamKey, { anyTree: true, workspacesOnly: true });
    if (team && leafWorkspaceIds(team.layout.tree).includes(ws.workspaceId)) {
      return toggleTileExpand(teamKey, ws.workspaceId, mode);
    }
    return toggleTileExpand(scopeId, undefined, mode);
  }
  const cell = scopeOf(scopeId, { anyTree: true })?.focused;
  return !!cell && toggleTileExpand(scopeId, cell, mode);
}

/** The expand chip and Esc: `scopeId`'s expanded tile restores, one layout undo step. */
export function restoreTileView(scopeId: TileScopeId): void {
  const scope = scopeOf(scopeId, { anyTree: true });
  const before = scope && snapshot(scope, scope.layout);
  useTileExpand.getState().restore(scopeId);
  if (scope && before) recordTileView(scope, before);
}

/** Records a view change over `before` as the person's step. */
function recordTileView(scope: KeyScope, before: LayoutSnapshot): void {
  recordLayoutChange(before, snapshot(scope, scope.layout), PERSON);
}

/** Moves keyboard focus to `cell` of scope `scopeId`'s tiles, after the commit that put it there
 *  renders: a workspace through today's switch, a tile onto its shown tab. */
export function focusTileCell(scopeId: TileScopeId, cell: string): void {
  const scope = scopeOf(scopeId);
  if (scope) focusCell(scope, cell);
}

/** Moves keyboard focus back to `cell` of `scopeId`'s tree, a workspace tile or a tile of its own,
 *  as a tile key does; nothing when the tree no longer holds it. */
export function refocusTileCell(scopeId: TileScopeId, cell: string): void {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  if (scope && leafWorkspaceIds(scope.layout.tree).includes(cell)) focusCell(scope, cell);
}

/** Whether `leaf`'s workspace tile of `scopeId` closes on its own once its tabs are gone: only in
 *  a split, and with another workspace tile on screen to be the active one when it is. Nobody
 *  asked for this close, so it never leaves the window with nothing open; the person's own close
 *  ({@link closeWorkspaceTile}) may. */
export function closesWhenEmptied(scopeId: TileScopeId, leaf: string): boolean {
  const s = useViewerStore.getState();
  if (!workspaceTileClosable(s, scopeId, leaf)) return false;
  const tree = selectScopeTileRoot(s, scopeId);
  const teamKey = resolveScope(s, scopeId)?.teamKey ?? "";
  const workspaces = s.workspaces[teamKey] ?? [];
  return (
    tree?.kind === "split" &&
    (s.activeWorkspace[teamKey] !== leaf ||
      leafWorkspaceIds(tree).some((id) => id !== leaf && workspaces.some((w) => w.id === id)))
  );
}

/** Whether, in viewer state `s`, `leaf`'s workspace tile of `scopeId` can close: the tiles draw
 *  it. It reads only `s` (no DOM, no other store), so a render can select it without redoing the
 *  tile keys' scope on every store update. */
export function workspaceTileClosable(s: ViewerState, scopeId: TileScopeId, leaf: string): boolean {
  if (!tileKeysOn() || !scopeId) return false;
  const scope = resolveScope(s, scopeId);
  if (!scope) return false;
  const leaves = leafWorkspaceIds(selectScopeTileRoot(s, scopeId));
  return leaves.includes(leaf) && (s.workspaces[scope.teamKey] ?? []).some((w) => w.id === leaf);
}

/** Whether `leaf`'s workspace tile of `scopeId` can close, its team, and the workspace to make
 *  active first when it is the active one: the tile beside, else another workspace tile, else
 *  none (`null`). Null when the tiles don't draw it. */
function workspaceTileClose(
  scopeId: TileScopeId,
  leaf: string,
): { teamKey: string; wasActive: boolean; next: string | null } | null {
  if (!workspaceTileClosable(useViewerStore.getState(), scopeId, leaf)) return null;
  if (groupLockProblem(scopeId, leaf)) return null;
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  if (!scope?.workspaces.has(leaf)) return null;
  const closed = closeTile(scope.layout, leaf);
  if (!closed) return null;
  const { teamKey } = scope;
  const wasActive = useViewerStore.getState().activeWorkspace[teamKey] === leaf;
  if (!wasActive) return { teamKey, wasActive, next: null };
  const others = leafWorkspaceIds(scope.layout.tree).filter((id) => id !== leaf);
  const next = [closed.focus, ...others].find(
    (id): id is string => !!id && scope.workspaces.has(id),
  );
  return { teamKey, wasActive, next: next ?? null };
}

/**
 * Closes the workspace tile `leaf` of `scopeId` as the tile keys close a tile: its leaf leaves the
 * tree, the tile beside takes its space and, with `focus`, the focus. The close is one layout
 * undo step and one closed entry, so undo and ⇧⌘T bring the tile back whole, with whatever tabs
 * the workspace keeps: the workspace itself stays open in the strip. When it is the active
 * workspace, the active one moves to the tile beside (else another workspace tile, else none:
 * the window shows nothing open) first, inside that same step: one undo makes it active again.
 * False with the flag off or when the tiles don't draw `leaf`; nothing changes then.
 */
export function closeWorkspaceTile(
  scopeId: TileScopeId,
  leaf: string,
  { focus = false }: { focus?: boolean } = {},
): boolean {
  const plan = workspaceTileClose(scopeId, leaf);
  if (!plan) return false;
  const { teamKey, wasActive, next } = plan;
  const store = useViewerStore.getState();
  if (wasActive && next) store.switchWorkspace(teamKey, next);
  else if (wasActive) store.clearActiveWorkspace(teamKey);
  // The switch may have pinned the drawn tree: the close applies to the tiles as they are now.
  const now = scopeOf(scopeId, { workspacesOnly: true });
  const closed = now && closeTile(now.layout, leaf);
  if (!now || !closed) {
    if (wasActive) store.switchWorkspace(teamKey, leaf);
    return false;
  }
  commit(
    now,
    closed.layout,
    { gesture: "tab.close" },
    { op: "closeToNeighbour", leafId: leaf },
    { record: false, closes: [{ op: "remember", entry: closed.entry }] },
  );
  // One step, the active workspace's move with it.
  const moved = (active: string | null) => (wasActive ? { active } : {});
  recordLayoutChange(
    { ...snapshot(now, now.layout), ...moved(leaf) },
    { ...snapshot(now, closed.layout), ...moved(next) },
    PERSON,
  );
  if (focus && closed.focus) focusCell({ ...now, layout: closed.layout }, closed.focus);
  return true;
}

/** The workspace tiles `after` draws that `before` did not, each back with the tab its close
 *  folded in (`reopenFoldedTab`), so none comes back empty. */
function reopenFoldedTabs(teamKey: string, before: TileLayout, after: TileLayout): void {
  const was = new Set(leafWorkspaceIds(before.tree));
  const workspaces = workspaceLeavesOf(teamKey);
  for (const leaf of leafWorkspaceIds(after.tree)) {
    if (!was.has(leaf) && workspaces.has(leaf)) reopenFoldedTab(teamKey, leaf);
  }
}

/** A tile key's name for the status line: a workspace's own name, else its tab's. */
export function tileNameOf(scopeId: TileScopeId, key: string): string {
  const scope = scopeOf(scopeId);
  return scope ? nameOf(scope, key) : tabFaceOfKey(key).name;
}

/**
 * Opens `key` in scope `scopeId`'s tiles: a thing already open is shown and focused where it is,
 * never copied, and like a tab pick records nothing; anything else opens as a tab of the focused
 * tile, else of the tile focused last (focus is outside the tiles, or in a workspace), else of the
 * first with room; when no tile takes it, it joins the current workspace as a tab after its
 * terminals' tabs (`currentWorkspaceOf`). It records once for layout undo. Keyboard focus goes to
 * it, unless `focus` is false. A file another window holds focuses that window instead. When every tile is full the status
 * line says so. False with the flag off or no tile on screen, so today's open runs.
 *
 * A `preview` open of a thing not yet open opens it as the cell's preview tab, in place of the
 * focused tile's preview when it has one (`tile-preview.ts`); any other open of a preview pins it.
 * An `empty` open also opens into a team with no tile tree, as its first tile.
 */
export function openKeyInTiles(
  scopeId: TileScopeId,
  key: string,
  options?: { preview?: boolean; empty?: boolean; focus?: boolean; by?: LayoutActor },
): boolean {
  return placeKeyInTiles(scopeId, key, options) !== "off";
}

/** `openKeyInTiles`, saying what it did (`tryOpenKeyInTiles`). */
function placeKeyInTiles(
  scopeId: TileScopeId,
  key: string,
  options?: {
    preview?: boolean;
    empty?: boolean;
    focus?: boolean;
    by?: LayoutActor;
    onScreenOnly?: boolean;
    replace?: string;
  },
): TileOpen {
  const opened = tryOpenKeyInTiles(scopeId, key, options);
  if (opened === "full") {
    const text = `Every tile is full. Close a tab to open ${tabFaceOfKey(key).name}.`;
    postStatusLine({ kind: "info", text });
  }
  return opened;
}

/** The tile `tryOpenKeyInTiles` would open `key` in, committing nothing: the one already holding
 *  it, else the focused tile, else the one focused last, else the first with room, never a
 *  workspace. Null with the flag off, no tile on screen, or every tile full. */
export function tileForNewTab(scopeId: TileScopeId, key: string): string | null {
  const scope = scopeOf(scopeId);
  if (!scope) return null;
  const leaves = leafWorkspaceIds(scope.layout.tree);
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, scopeId);
  const lastFocused = recent.find((c) => leaves.includes(c) && !scope.workspaces.has(c)) ?? null;
  const focus = { focused: focusedTile(scope), lastFocused };
  return placeKey(scope.layout, key, focus, scope.noOpens)?.cell ?? null;
}

/** What `tryOpenKeyInTiles` did: opened it, focused the window that holds it, found every tile
 *  full, or had no tiles to open in. */
export type TileOpen = "opened" | "held" | "full" | "off";

/** `openKeyInTiles` that says nothing when every tile is full, for a caller with somewhere else
 *  to open the key. A key not yet open starts clean (`forgetFileTileState`). With `empty`, a team
 *  with no tile tree at all (a workspace whose every tile closed) gets the key as its first tile.
 *  With `focus` false, keyboard focus stays where it is (an open the user did not ask for).
 *  With no workspace open, an open the user asked for opens a new "Untitled ‹n›" for the key;
 *  one that would join the Foreman's workspace joins the other workspace used most recently
 *  instead, else a new "Untitled ‹n›". With `onScreenOnly` (and `focus` false), one that would
 *  join the Foreman's workspace joins another workspace already on screen instead, else is "off",
 *  and a workspace it joins keeps the tab it shows. `by` records the layout step as that
 *  actor's. */
export function tryOpenKeyInTiles(
  scopeId: TileScopeId,
  key: string,
  {
    preview = false,
    empty = false,
    focus: takeFocus = true,
    by = PERSON,
    onScreenOnly = false,
    replace,
    carry = false,
    into,
    activate = true,
  }: {
    preview?: boolean;
    empty?: boolean;
    focus?: boolean;
    by?: LayoutActor;
    onScreenOnly?: boolean;
    replace?: string;
    /** The key comes from another place with its file state (unsaved edits): keep it. */
    carry?: boolean;
    /** The workspace the key joins when no tile takes it, as a send names it: never the
     *  Foreman's redirect. */
    into?: string;
    /** False: no tile changes the tab it shows, and no other window is raised (an agent's open
     *  the person isn't watching). */
    activate?: boolean;
  } = {},
): TileOpen {
  // A tree of workspaces alone takes the key too: it joins the current workspace.
  // A key another scope of the team holds is shown and focused there: a tile is in one scope.
  // A workspace there keeps the tab it shows, as a join does, for an open nobody asked to see.
  const held = scopeHoldingKey(scopeId, key);
  if (held && held.scope.id !== scopeId) {
    const shown = placeKey(held.scope.layout, key, { focused: null }, held.scope.noOpens, null, {
      showJoin: takeFocus || !onScreenOnly,
      activate,
    });
    if (shown)
      commit(held.scope, shown.layout, { gesture: "tile.open" }, undefined, {
        record: false,
        by,
        rebase: true,
      });
    if (!preview) pinTilePreview(key);
    // A key joined to a workspace's tile takes focus on its tab, not on the workspace's terminal.
    if (takeFocus)
      focusCell(held.scope, held.cell, {
        joined: held.scope.workspaces.has(held.cell) && held.cell !== key,
      });
    return "opened";
  }
  let scope = scopeOf(scopeId, { empty, workspacesOnly: true });
  const teamKey = teamOfScope(scopeId);
  // With no workspace open, a person's open opens a new "Untitled ‹n›" and joins it.
  if (!scope && takeFocus && untitledOpener && openWorkspaceCount(teamKey) === 0) {
    untitledOpener(teamKey);
    scope = scopeOf(scopeId, { workspacesOnly: true });
  }
  if (!scope) return "off";
  // A file another window holds opens there, as a viewer tab's open does (`guardSatelliteItems`).
  const item = itemKeyOfTileTab(teamKey, key);
  if (item && (activate ? focusSatelliteHolding : satelliteHolds)(teamKey, item.id)) return "held";
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, scopeId);
  const named = into && leafWorkspaceIds(scope.layout.tree).includes(into) ? into : null;
  let join = named ?? currentWorkspaceOf(scope, recent);
  // A person's open that would join the Foreman's workspace goes to another one instead, which it
  // brings on screen; one that asks for `onScreenOnly` joins only one already there.
  let quietlyAway = false;
  if (!named && join && isForemanWorkspaceId(join) && !tileTakes(scope, key, recent)) {
    if (takeFocus) {
      const away = awayFromForeman(scopeId, join);
      if (away) ({ scope, join } = away);
    } else if (onScreenOnly) {
      join = otherWorkspaceOnScreen(scope, recent);
      quietlyAway = true;
    }
  }
  const { layout, workspaces, noOpens } = scope;
  const leaves = leafWorkspaceIds(layout.tree);
  // The last tile that takes opens: one that takes none (a workspace's, by default) is passed over.
  const lastFocused = recent.find((c) => leaves.includes(c) && !noOpens.has(c)) ?? null;
  const focus = { focused: focusedTile(scope), lastFocused };
  const open = leaves.some((cell) => tabsOf(layout.cells, cell).keys.includes(key));
  const replaceCell = replace && !open ? cellHoldingKey(layout, replace) : null;
  if (replace && replaceCell) {
    // A page change in place: the new key takes the old one's cell, place and focus.
    forgetFileTileState(key);
    const cells = activateTab(
      replaceTab(layout.cells, replaceCell, replace, key),
      replaceCell,
      key,
    );
    const swapped = { ...layout, cells };
    commit(scope, swapped, { gesture: "tile.open" }, undefined, {
      record: false,
      by,
      rebase: true,
    });
    // The history goes with the tab once the key is on screen, so a kept-alive page redraws it.
    movePageHistory(replace, key);
    forgetFileTileState(replace);
    if (takeFocus) focusCell({ ...scope, layout: swapped }, replaceCell);
    return "opened";
  }
  const asPreview = preview && !open;
  const placed: { layout: TileLayout; cell: string; replaced?: string | null } | null =
    asPreview && leaves.length > 0
      ? previewPlacement(layout, key, focus, noOpens, join)
      : placeKey(layout, key, focus, noOpens, join, {
          showJoin: takeFocus || !onScreenOnly,
          activate,
        });
  // With no other workspace on screen, it has nowhere to go: the caller opens it elsewhere.
  if (!placed) return quietlyAway && !join ? "off" : "full";
  if (!open && !carry) forgetFileTileState(key);
  commit(scope, placed.layout, { gesture: "tile.open" }, undefined, { record: !open, by });
  if (asPreview) setTilePreview(key, placed.cell, placed.replaced ?? null);
  else if (!preview) pinTilePreview(key);
  if (takeFocus) {
    const joined = workspaces.has(placed.cell) && placed.cell !== key;
    focusCell({ ...scope, layout: placed.layout }, placed.cell, { joined });
  }
  return "opened";
}

/**
 * Opens `key` beside the tile of scope `scopeId` that holds `besideKey` as a tab, its own tile or
 * a workspace's, by Open to the side's own drop (`sideDropOf`): shown in the tile to its right,
 * else in a new tile split off to its right. A workspace to its right takes no tab, so the key
 * splits off before it. The open is one commit and one layout undo step, by `by`; keyboard focus
 * moves to the key only with `focus`. False, changing nothing, with the flag off, when no tile of
 * the scope holds `besideKey`, when `key` is open in the team's tiles already or another window
 * holds it, and when the tile holding `besideKey` takes no more tabs: the caller opens it as any
 * key.
 */
export function openKeyBesideKey(
  scopeId: TileScopeId,
  key: string,
  besideKey: string,
  { focus = false, by = PERSON }: { focus?: boolean; by?: LayoutActor } = {},
): boolean {
  const held = scopeHoldingKey(scopeId, besideKey);
  if (!held || held.scope.id !== scopeId || liveCopyOf(scopeId, key)) return false;
  const { scope, cell } = held;
  const { layout, workspaces } = scope;
  const right = tileNeighbour(layout.tree, cell, "right");
  const drop =
    (right && sideDropOf(layout, workspaces, cell, key, { tileId: right, side: "center" })) ||
    sideDropOf(layout, workspaces, cell, key);
  if (!drop) return false;
  forgetFileTileState(key);
  if (!commit(scope, drop.layout, { gesture: "docTile.openSide" }, undefined, { by })) return false;
  if (focus) focusCell({ ...scope, layout: drop.layout }, drop.cell);
  return true;
}

/**
 * Opens `key`, which no tile holds, as a new tile right of scope `scopeId`'s focused tile (else
 * the one focused last, else the workspace on screen), as Open to the Side does, so it never hides
 * the tile in use. One layout undo step. The key comes with its file state. The tile it opened as,
 * or null with the flag off, no tile on screen or no room for a new tile (the caller then opens
 * it as a tab).
 */
export function openKeyAsNewTile(scopeId: TileScopeId, key: string): string | null {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  if (!scope) return null;
  const leaves = leafWorkspaceIds(scope.layout.tree);
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, scopeId);
  const beside = scope.focused ?? recent.find((c) => leaves.includes(c)) ?? leaves[0];
  if (!beside) return null;
  const dropped = dropAt(
    scope.layout,
    { kind: "outside", cell: "", key },
    { tileId: beside, side: "right" },
  );
  if (!dropped) return null;
  const renamed = dropped.renamed;
  if (!commit(scope, dropped.layout, { gesture: "tile.dragSplit" }, undefined, { renamed }))
    return null;
  focusCell({ ...scope, layout: dropped.layout }, dropped.cell);
  return dropped.cell;
}

/** Opens and shows a new "Untitled ‹n›" in a team, for an open with no workspace to join. */
type UntitledOpener = (teamKey: string) => void;

let untitledOpener: UntitledOpener | null = null;

/** Installs what opens a new "Untitled ‹n›" (`named-workspaces-app.ts`, once the named
 *  workspaces boot); null removes it, so an open with no workspace open does what it did. */
export function setUntitledOpener(opener: UntitledOpener | null): void {
  untitledOpener = opener;
}

/** Whether `key` is open in `scope`'s tiles, or a tile with tabs of its own takes it. */
function tileTakes(scope: KeyScope, key: string, recent: readonly string[]): boolean {
  const leaves = leafWorkspaceIds(scope.layout.tree);
  const lastFocused = recent.find((c) => leaves.includes(c) && !scope.workspaces.has(c)) ?? null;
  const focus = { focused: focusedTile(scope), lastFocused };
  return placeKey(scope.layout, key, focus, scope.noOpens) !== null;
}

/** For a person's open that would join the Foreman's workspace `foreman`: shows the other open
 *  workspace used most recently (not the Foreman's), else opens a new "Untitled ‹n›", and returns
 *  it to join with the scope it shows in. Null when neither came on screen. */
function awayFromForeman(
  scopeId: TileScopeId,
  foreman: string,
): { scope: KeyScope; join: string } | null {
  const teamKey = teamOfScope(scopeId);
  const s = useViewerStore.getState();
  const open = new Set((s.workspaces[teamKey] ?? []).map((w) => w.id));
  const other = (s.mruWorkspaceStack[teamKey] ?? []).find(
    (id) => id !== foreman && open.has(id) && !isForemanWorkspaceId(id),
  );
  if (other) s.activateTrayWorkspace(teamKey, other);
  else if (untitledOpener) untitledOpener(teamKey);
  else return null;
  const join = other ?? useViewerStore.getState().activeWorkspace[teamKey];
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  if (!join || join === foreman || !scope) return null;
  return leafWorkspaceIds(scope.layout.tree).includes(join) ? { scope, join } : null;
}

/** For an `onScreenOnly` open that would join the Foreman's workspace: the workspace on
 *  screen in `scope` it joins instead, by `currentWorkspaceOf`'s order with the Foreman's passed
 *  over, or null. It brings nothing on screen and starts nothing. */
function otherWorkspaceOnScreen(scope: KeyScope, recent: readonly string[]): string | null {
  const others = leafWorkspaceIds(scope.layout.tree).filter(
    (c) => scope.workspaces.has(c) && !isForemanWorkspaceId(c),
  );
  const active = useViewerStore.getState().activeWorkspace[scope.teamKey] ?? null;
  return [...recent, active, ...others].find((c): c is string => !!c && others.includes(c)) ?? null;
}

/** How many workspaces `teamKey` has open. */
function openWorkspaceCount(teamKey: string): number {
  return useViewerStore.getState().workspaces[teamKey]?.length ?? 0;
}

/** The workspace a key joins when no tile takes it: the focused leaf when it is a workspace, else
 *  the workspace focused most recently, else the team's active one, else the first in the tree. */
function currentWorkspaceOf(scope: KeyScope, recent: readonly string[]): string | null {
  const leaves = leafWorkspaceIds(scope.layout.tree).filter((c) => scope.workspaces.has(c));
  const active = useViewerStore.getState().activeWorkspace[scope.teamKey] ?? null;
  return (
    [scope.focused, ...recent, active, ...leaves].find(
      (c): c is string => !!c && leaves.includes(c),
    ) ?? null
  );
}

/**
 * Forgets the window-local state a file tile's tab keeps by its key: its private override, its
 * preview mark, its panels and its edit mode. A tab that closes forgets it, and a file opened
 * again (Open to the side, ⇧⌘T, any open) starts from the team's file, read-only, pinned and
 * with no panel open. A file with unsaved edits keeps it all: its body is kept alive with them
 * (its leaf left with no close), so it comes back as it was. A file outside the team's content
 * (`docpath:`) is only ever read, so it keeps only its preview mark. A key of any other kind has
 * none. `copy` is the copy that closed or opened anew (the tiles', by default): a file the file
 * area still holds keeps its tab state, and only the tiles' own edit mode goes; the area's copy
 * and its unsaved edits are never touched from the tiles.
 */
export function forgetFileTileState(key: string, copy: FileCopy = "tiles"): void {
  const kind = tileKindOf(key);
  if ((kind !== "file" && kind !== "path") || isTileFileDirty(key, copy)) return;
  setTileFileEditing(key, false, copy);
  if (copy === "tiles" && useViewerStore.getState().fileArea.tabs.includes(key)) return;
  setTilePrivateOverride(key, null);
  pinTilePreview(key);
  closeTileFilePanels(key);
  forgetPageHistory(key);
}

/** Where a preview open of `key` lands in `layout`, as `placeKey` tries cells: the focused tile,
 *  the one focused last, then the rest, never a workspace but `join`, tried last. */
function previewPlacement(
  layout: TileLayout,
  key: string,
  focus: { focused: string | null; lastFocused: string | null },
  noOpens: ReadonlySet<string>,
  join: string | null,
): { layout: TileLayout; cell: string; replaced: string | null } | null {
  const leaves = leafWorkspaceIds(layout.tree);
  const order = [focus.focused, focus.lastFocused, ...leaves].filter(
    (c, i, all): c is string =>
      !!c && leaves.includes(c) && !noOpens.has(c) && all.indexOf(c) === i,
  );
  if (join && leaves.includes(join)) order.push(join);
  const placed = placePreviewKey(layout.cells, tilePreviews(), key, order);
  if (!placed) return null;
  return {
    layout: { ...layout, cells: placed.cells },
    cell: placed.cell,
    replaced: placed.replaced,
  };
}

/** Opens the changed file at `filePath` in scope `scopeId`'s tiles, as a tab showing its Changes
 *  read from the repo at `navRepoPath`, in the team's content or outside it (`fileTileKeyOf`). The
 *  nav's Changes filter opens it. A file already open there turns to its Changes. False with the
 *  flag off and for a path no tile key holds, so today's open runs. */
export function openChangeInTiles(
  scopeId: TileScopeId,
  navRepoPath: string,
  filePath: string,
  options?: { preview?: boolean },
): boolean {
  if (!tileKeysOn()) return false;
  const key = fileTileKeyOf(teamOfScope(scopeId), filePath);
  if (key === null) return false;
  if (placeKeyInTiles(scopeId, key, options) === "off") return false;
  setTileFileChange(key, navRepoPath);
  return true;
}

/**
 * Opens the file at `filePath` in scope `scopeId`'s tiles (`openKeyInTiles`): a file of any type in
 * that team's content, showing the team's file (`OtherDocBody` renders the types without a tile
 * body of their own), or a file outside it by its absolute path (`fileTileKeyOf`). A private file
 * that replaces one of the team's (`scratch.replacesTeam`) opens as that file's tile showing the
 * private file (`tile-private-override.ts`), unless another window holds the team file. A tile
 * that is editing keeps the file it edits and is only focused. `preview` opens it as a preview
 * tab (`openKeyInTiles`); `focus` false leaves keyboard focus where it is; `by` records the layout
 * step as that actor's (the person by default); `onScreenOnly` as in `tryOpenKeyInTiles`.
 * `keyTeam` keys the file by another team's content (its `doc:` ref), opening it in this scope's
 * tiles. `besideKey` opens it beside the tile holding that key (`openKeyBesideKey`), and where it
 * can't, as without it. False with the flag off, for a private file that replaces none of the team's and for a
 * path no tile key holds, so today's open runs. The override is noted only once the file is in
 * the tiles: when every tile is full nothing is.
 */
export function openFileInTiles(
  scopeId: TileScopeId,
  filePath: string,
  scratch?: { replacesTeam: boolean },
  options?: {
    preview?: boolean;
    focus?: boolean;
    keyTeam?: string;
    by?: LayoutActor;
    onScreenOnly?: boolean;
    besideKey?: string;
    /** The key of the tab this file takes the place of; see `tryOpenKeyInTiles`. */
    replace?: string;
  },
): boolean {
  if (!tileKeysOn()) return false;
  const mine = privateFile(filePath);
  const contentRoot = scratch?.replacesTeam ? mine?.contentRoot : null;
  if (mine && !contentRoot) return false;
  const teamKey = options?.keyTeam ?? teamOfScope(scopeId);
  const key = contentRoot
    ? teamFileKeyOfPrivate(teamKey, filePath, contentRoot)
    : fileTileKeyOf(teamKey, filePath);
  if (key === null) return false;
  // The team file another window holds is not the file asked for: the private one opens as today.
  const team = contentRoot ? itemKeyOfTileTab(teamKey, key) : null;
  if (team && satelliteHolds(teamKey, team.id)) return false;
  const beside =
    options?.besideKey &&
    openKeyBesideKey(scopeId, key, options.besideKey, {
      focus: options.focus ?? true,
      by: options.by,
    });
  const placed = beside ? "opened" : placeKeyInTiles(scopeId, key, options);
  if (placed === "off") return false;
  if (placed === "opened" && !isTileFileEditingInAnyCopy(key)) {
    if (contentRoot) setTilePrivateOverride(key, { path: filePath, contentRoot, shown: true });
    else showTilePrivateVersion(key, false);
  }
  return true;
}

/** The tile key of the team file a private file at `filePath`, under `contentRoot`, replaces. */
export function teamFileKeyOfPrivate(teamKey: string, filePath: string, contentRoot: string) {
  const { orgSlug: org, teamName: team } = parseTeamKey(teamKey);
  const orgRoot = useOrgStore.getState().orgs.find((o) => o.slug === org)?.org_root;
  if (!team || !orgRoot || !filePath.startsWith(`${contentRoot}/`)) return null;
  const relative = filePath.slice(contentRoot.length + 1);
  return fileTileKeyOf(teamKey, `${pathToTeamContentDirSync(orgRoot, team)}/${relative}`);
}

/** The tile key of a file of any type: a `doc:` key for one in `teamKey`'s content, a
 *  `docpath:` key by its absolute path for one outside it (a source repo's or a worktree's).
 *  Null for a relative path, one with a `.` or `..` segment, and until the team's org is known. */
export function fileTileKeyOf(teamKey: string, filePath: string): string | null {
  const { orgSlug: org, teamName: team } = parseTeamKey(teamKey);
  const orgRoot = useOrgStore.getState().orgs.find((o) => o.slug === org)?.org_root;
  if (!team || !orgRoot) return null;
  const root = `${pathToTeamContentDirSync(orgRoot, team)}/`;
  const parsed = filePath.startsWith(root)
    ? parseTileRef({ kind: "file", org, team, path: filePath.slice(root.length) })
    : parseTileRef({ kind: "path", org, team, path: filePath });
  return parsed.ok ? tileKeyOf(parsed.ref) : null;
}

/** How many frames a focus move waits for a new tile's frame to mount. */
const FOCUS_FRAMES = 3;

/** Moves keyboard focus to `cell` of `scope`'s team: a workspace through today's switch, a tile
 *  onto its shown tab. With `joined`, a key just opened among a workspace's tabs: the switch makes
 *  the workspace current and its tab, not its terminal, takes the keyboard. A move inside an
 *  agent's change (`asAgent`) lands only where the keyboard is free (`mayTakeFocus`), checked
 *  again when it lands: refused, the person typing in another tile keeps the keyboard, the
 *  tile-focus store its tile and the switch its current workspace. The open itself (the tab
 *  added and shown) is already committed. */
function focusCell(scope: KeyScope, cell: string, { joined = false } = {}): void {
  // Typing in the asking agent's own tile, the person is talking to it: the move is theirs too.
  const asked = !unasked() || inAgentsOwnTile();
  const may = () => mayTakeFocus(() => holdsKeyboard(scope, cell), asked);
  if (!may()) return;
  if (scope.workspaces.has(cell)) {
    useTileFocus.getState().blurTiles(scope.id);
    switchContext({ teamKey: scope.teamKey, workspaceId: cell }, "nav");
    if (joined) {
      focusAfterRender(() => !may() || focusShownTab(cell));
      return;
    }
    focusActiveWorkspaceTerminal(scope.teamKey);
    // The switch focuses the terminal only while the bottom pane shows, but a workspace drawn as
    // a tile is on screen either way: its terminal, else its shown tab, unless a newer switch
    // has made another workspace current or a newer activation (even of this one) has landed.
    const generation = currentActivationGeneration(scope.teamKey);
    const current = () =>
      currentActivationGeneration(scope.teamKey) === generation &&
      useViewerStore.getState().activeWorkspace[scope.teamKey] === cell;
    focusAfterRender(
      (last) =>
        !current() ||
        !may() ||
        focusWorkspaceTerminal(cell) ||
        (last && (focusShownTab(cell) || focusEmptyStart(cell))),
    );
    return;
  }
  useTileFocus.getState().focusTile(scope.id, cell);
  focusAfterRender(() => !may() || focusShownTab(cell));
}

/** Runs `land` after the commit renders, then again each frame until it returns true or
 *  `frames` have passed: a tile just opened has no frame until it mounts. `last` is set on the
 *  final try. */
function focusAfterRender(land: (last: boolean) => boolean, frames = FOCUS_FRAMES): void {
  requestAnimationFrame(() => {
    if (!land(frames <= 1) && frames > 1) focusAfterRender(land, frames - 1);
  });
}

/** Focuses the New terminal button of `cell`'s empty body, a workspace tile with no tabs: it has
 *  no terminal or tab to take focus, and focus must not stay behind in the tile it came from. */
function focusEmptyStart(cell: string): boolean {
  const body = `[data-tile-body="${CSS.escape(cell)}"][data-tile-shown="true"]`;
  const button = queryShown(`${body} [data-testid="workspace-terminal-empty-new"]`);
  button?.focus();
  return !!button;
}

/**
 * Focuses the selected tab of `cell`'s shown body, if there is one: every tab body draws a
 * frame of its own and the hidden ones can't take focus. A warm team hidden behind this one may
 * hold a tile of the same key, so the lookup skips hidden teams. Returns whether it focused.
 */
function focusShownTab(cell: string): boolean {
  const frame = `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${CSS.escape(cell)}"]`;
  const tab = queryShown(`${frame} [role="tab"][aria-selected="true"]`);
  tab?.focus();
  return !!tab;
}

/** ⌥⌘+arrow: focus moves to the tile beside; at an edge nothing happens. A tree of workspaces
 *  alone takes it too, but leaves an edge to today's key: a grid's cell nav, else its nudge. */
export function focusTileToward(direction: TileDirection): boolean {
  const scope = scopeOf(focusedScopeId(), { workspacesOnly: true });
  if (!scope?.focused) return false;
  const neighbour = tileNeighbour(scope.layout.tree, scope.focused, direction);
  if (neighbour) focusCell(scope, neighbour);
  else if (leafWorkspaceIds(scope.layout.tree).every((leaf) => scope.workspaces.has(leaf))) {
    return false;
  }
  return true;
}

/** ⌃⌥⌘+arrow: the focused tile group moves that way (`moveGroupToward`), as one undo step,
 *  keeping the focus; where it can't move nothing happens. A tree of workspaces alone takes it
 *  too. */
export function moveFocusedGroupToward(direction: TileDirection): boolean {
  const scope = scopeOf(focusedScopeId(), { workspacesOnly: true });
  if (!scope?.focused) return false;
  if (!sayIfLocked(scope.id, scope.focused)) moveIn(scope, scope.focused, direction);
  return true;
}

/** Move group ▸ and an agent's `tile_move` by direction: group `cell` of `scopeId` moves that
 *  way as one undo step by `by` (the person by default). The person's move keeps the focus on
 *  it; an agent's never moves the focus. False with the flag off, no tile on screen, or nothing
 *  moved. */
export function moveGroup(
  scopeId: TileScopeId,
  cell: string,
  direction: TileDirection,
  by: LayoutActor = PERSON,
): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  return !!scope && moveIn(scope, cell, direction, by);
}

/** Whether group `cell` of `scopeId` would move that way, for the menu's rows. */
export function canMoveGroup(
  scopeId: TileScopeId,
  cell: string,
  direction: TileDirection,
): boolean {
  return moveGroupToward(tileLayoutOf(scopeId).tree, cell, direction) !== null;
}

function moveIn(scope: KeyScope, cell: string, direction: TileDirection, by = PERSON): boolean {
  if (groupLockProblem(scope.id, cell)) return false;
  const tree = moveGroupToward(scope.layout.tree, cell, direction);
  if (!tree) return false;
  const layout = { ...scope.layout, tree };
  commit(scope, layout, { gesture: "tile.moveKey" }, undefined, { by });
  if (by.kind === "person") focusCell({ ...scope, layout }, cell);
  return true;
}

/** The hint where a span has nowhere to go. */
export const NOTHING_TO_SPAN = "Nothing to span into here. Drag the divider to resize.";

/**
 * ⌃⌘+arrow: the focused tile group spans one band that way (`spanToward`), like a table cell's
 * colspan, as one undo step. A group the band holds whole is covered: out of the tree, its tabs
 * and bodies kept, and named by a chip on the spanning group (`tile-cover-chip.tsx`). The
 * opposite arrow first gives back the group's last span, exactly, covered groups and all
 * (`tile-span-stack.ts`); with none to give back it spans that way. Where it has nowhere to go,
 * or the span would cover a workspace's tile, cut a group into an L or leave one under the floor,
 * nothing changes and the status line says so.
 */
export function spanFocusedGroupToward(direction: TileDirection): boolean {
  const scope = scopeOf(focusedScopeId(), { workspacesOnly: true });
  if (!scope?.focused) return false;
  spanIn(scope, scope.focused, direction);
  return true;
}

/** Span ▸: group `cell` of `scopeId` spans or gives back that way, as the key does. False with
 *  the flag off, no tile on screen, or nothing changed. */
export function spanGroup(scopeId: TileScopeId, cell: string, direction: TileDirection): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  return !!scope && spanIn(scope, cell, direction);
}

/** Whether group `cell` of `scopeId` would span or give back that way, for the menu's rows. */
export function canSpanGroup(
  scopeId: TileScopeId,
  cell: string,
  direction: TileDirection,
): boolean {
  const { tree } = tileLayoutOf(scopeId);
  if (giveBackOf(scopeId, tree, cell, direction)) return true;
  const spanned = tree && spanToward(tree, cell, direction);
  const workspaces = workspaceLeavesOf(scopeId);
  return !!spanned && !spanned.covered.some((id) => workspaces.has(id));
}

/** The cover chip: gives back the spans that covered `covered`, newest first, as one undo step, so
 *  it is back where it was with its tabs. False when it is covered by none of `cell`'s spans. */
export function uncoverGroup(scopeId: TileScopeId, cell: string, covered: string): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  if (!scope) return false;
  const hit = coveredBy(scope.id, scope.layout.tree, cell).find((c) => c.group.cell === covered);
  if (!hit) return false;
  giveBack(scope, spanStepsOf(scope.id, scope.layout.tree).slice(hit.step));
  popSpanStep(scope.id, hit.step);
  return true;
}

/** Gives back `steps`, the newest last: the tree before the first, and every group they covered
 *  with its tabs. */
function giveBack(scope: KeyScope, steps: readonly SpanStep[]): void {
  let cells = scope.layout.cells;
  for (const step of steps) for (const group of step.covered ?? []) cells = withTabs(cells, group);
  commit(scope, { tree: steps[0].before, cells }, { gesture: "tile.spanKey" }, undefined, {
    spans: true,
  });
}

/** `cells` with `group`'s cell holding its tabs again. A cell holding only its own key keeps no
 *  entry. */
function withTabs(cells: CellTabsMap, { cell, tabs }: CoveredGroup): CellTabsMap {
  return withCell(cells, cell, tabs.keys.length === 1 && tabs.keys[0] === cell ? null : tabs);
}

/** `layout` with `covered` back in it, each at the end of the tree with the tabs it held. */
function withCovered(layout: TileLayout, covered: readonly CoveredGroup[]): TileLayout {
  let { tree, cells } = layout;
  for (const group of covered) {
    if (tree && findLeafPath(tree, group.cell)) continue;
    tree = appendLeaf(tree, group.cell);
    cells = withTabs(cells, group);
  }
  return tree === layout.tree ? layout : { tree, cells };
}

function spanIn(scope: KeyScope, cell: string, direction: TileDirection): boolean {
  const { tree } = scope.layout;
  const back = giveBackOf(scope.id, tree, cell, direction);
  if (back) {
    giveBack(scope, [back]);
    popSpanStep(scope.id);
    return true;
  }
  const spanned = tree && spanToward(tree, cell, direction);
  // A workspace's own tile is never covered: the tree takes every open workspace back.
  const coversWorkspace = spanned?.covered.some((id) => scope.workspaces.has(id));
  if (!tree || !spanned || coversWorkspace || underFloor(tree, spanned.tree, cell)) {
    postStatusLine({ kind: "info", text: NOTHING_TO_SPAN });
    return false;
  }
  // A covered group leaves the tree; its tabs ride on the step, and its cell keeps them meanwhile.
  const covered = spanned.covered.map((id) => ({ cell: id, tabs: tabsOf(scope.layout.cells, id) }));
  commit(scope, { ...scope.layout, tree: spanned.tree }, { gesture: "tile.spanKey" }, undefined, {
    spans: true,
  });
  pushSpanStep(scope.id, {
    cell,
    way: direction,
    before: tree,
    after: spanned.tree,
    ...(covered.length > 0 ? { covered } : {}),
  });
  return true;
}

/** Whether `after` leaves a tile narrower than the floor that `before` didn't, measured by
 *  `cell`'s frame on screen. The floor is a width's: a tile left short only draws its short form.
 *  Nothing to measure (no frame), nothing under it. */
function underFloor(before: MosaicNode, after: MosaicNode, cell: string): boolean {
  const frame = queryShown(`[data-tile-frame="${CSS.escape(cell)}"]`);
  const rect = leafRects(before).get(cell);
  const width = frame?.getBoundingClientRect().width ?? 0;
  if (!rect || width === 0) return false;
  return narrowsUnderFloor(before, after, width / rect.w, null, "row");
}

/** ⌥⌘= and Even out sizes: every split of scope `scopeId`'s tiles (the active team's by default)
 *  evens out, as one undo step; already even, nothing changes. False with the flag off or no
 *  tile on screen. */
export function evenOutTiles(scopeId: TileScopeId = focusedScopeId()): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  const tree = scope?.layout.tree;
  if (!scope || !tree) return false;
  const next = evenSizes(tree);
  if (next !== tree) {
    commit(scope, { ...scope.layout, tree: next }, { gesture: "sizes.evenOut" }, { op: "evenOut" });
  }
  return true;
}

/** Arrange ▾: scope `scopeId`'s tiles (the active team's by default) are laid out as `preset`
 *  evenly, in their order, each keeping its tabs, as one undo step; already so, nothing changes.
 *  False with the flag off or no tile on screen. */
export function arrangeTiles(
  preset: LayoutPreset,
  scopeId: TileScopeId = getActiveTeamKey(),
): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  return scope ? arrangeIn(scope, preset) : false;
}

/** ⌘⇧L with tiles on: scope `scopeId`'s tiles step to the next arrangement Arrange ▾ offers them
 *  (Side by side → Stacked → Grid, Grid from three tiles), as `arrangeTiles` does (one undo step);
 *  a layout from a drag starts at Side by side. False with the flag off or no tile on screen. */
export function cycleTileArrangement(scopeId: TileScopeId = getActiveTeamKey()): boolean {
  const scope = scopeOf(scopeId, { workspacesOnly: true });
  const tree = scope?.layout.tree;
  if (!scope || !tree) return false;
  const ring = arrangementsFor(leafWorkspaceIds(tree).length);
  const at = ring.indexOf(presetOfTree(tree) as LayoutPreset);
  return arrangeIn(scope, ring[(at + 1) % ring.length]);
}

function arrangeIn(scope: KeyScope, preset: LayoutPreset): boolean {
  const tree = scope.layout.tree;
  if (!tree) return false;
  const next = buildPresetTree(preset, leafWorkspaceIds(tree));
  if (next && !isArrangedAs(tree, next)) {
    commit(scope, { ...scope.layout, tree: next }, { gesture: "layout.preset" });
  }
  return true;
}

/** ⌥⇧⌘+arrow: the focused tile's shown tab joins the tile beside, or splits off into its own. */
export function moveFocusedTabToward(direction: TileDirection): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const key = tabsOf(scope.layout.cells, cell).active;
  // Into the tile beside, a workspace's too (after its terminals), as into any group.
  const moved = moveTabToward(scope.layout, cell, key, direction);
  if (!moved) return true;
  commit(scope, moved.layout, { gesture: "tile.joinSplit" }, undefined, { renamed: moved.renamed });
  focusCell({ ...scope, layout: moved.layout }, moved.cell);
  return true;
}

/** Shows another tab of the focused tile (`show` picks it), recording nothing, and keyboard
 *  focus follows onto it when it was in the tile. With no other tab to show (one tab, or tab N
 *  past its last), the tile shows the blocked cue. */
function showFocusedTab(show: (cells: Cells, cell: string) => Cells): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const cells = show(scope.layout.cells, cell);
  if (cells === scope.layout.cells) {
    const frame = `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${CSS.escape(cell)}"]`;
    flashBlockedNav(queryShown(frame), "pulse");
    return true;
  }
  const inTile = focusedCellInDom(scope.layout.cells) === cell;
  useTileCellTabs.getState().update(scope.teamKey, () => cells);
  if (inTile) focusCell(scope, cell);
  return true;
}

/** ⌥⌘1…9: shows tab N of the focused tile; ⌥⌘9 the last. */
export function pickFocusedTab(n: number): boolean {
  return showFocusedTab((cells, cell) => pickTab(cells, cell, n));
}

/** ⇧⌘] and ⇧⌘[: shows the next or previous tab of the focused tile, wrapping at the ends. */
export function stepFocusedTab(way: "next" | "prev"): boolean {
  return showFocusedTab((cells, cell) => stepTab(cells, cell, way));
}

/** ⌥⇧⌘, and ⌥⇧⌘.: moves the focused tile's shown tab one place left or right in its bar. */
export function shiftFocusedTab(by: -1 | 1): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  const { cells } = scope.layout;
  const next = shiftTab(cells, cell, tabsOf(cells, cell).active, by);
  commit(scope, { ...scope.layout, cells: next }, { gesture: "tab.reorder" });
  return true;
}

/** A shell's tab ends its terminal when it closes, so it has nothing to come back to. */
const reopenable = (key: string) => tileKindOf(key) !== "shell";

/**
 * ⌘W in a tile: closes the focused tile's shown tab, after the close checks (`beforeClose`; a
 * shell asks before it ends). Every tab leaves by the kit's close: the last tab closes the tile,
 * its neighbour takes the space and focus. A terminal's then ends through its tile close: an
 * agent keeps running, a shell ends. What closed is remembered for ⇧⌘T, and a file's tab state
 * is forgotten (`forgetFileTileState`). Only with keyboard focus in the tile: ⌘W anywhere else
 * closes what it closes today.
 */
export function closeFocusedTab(): boolean {
  if (closeFocusedEmptyWorkspaceTile()) return true;
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell || focusedCellInDom(scope.layout.cells) !== cell) return false;
  void closeTabOf(scope, cell, tabsOf(scope.layout.cells, cell).active);
  return true;
}

/** ⌘W with keyboard focus in an empty workspace tile (no terminals, no tabs joined): closes the
 *  tile as its × does. False for any other focus, and for the only tile, so ⌘W does today's. */
function closeFocusedEmptyWorkspaceTile(): boolean {
  const scope = scopeOf(focusedScopeId(), { workspacesOnly: true });
  const cell = scope?.focused;
  if (!scope || !cell || !scope.workspaces.has(cell)) return false;
  if (focusedCellInDom(scope.layout.cells) !== cell) return false;
  const s = useViewerStore.getState();
  if (selectWorkspaceTabs(s, scope.teamKey, cell).length > 0) return false;
  if (tabsOf(scope.layout.cells, cell).keys.some((key) => key !== cell)) return false;
  return closeWorkspaceTile(scope.id, cell, { focus: true });
}

/**
 * Closes `key`'s tab in `scopeId`'s tile `cell` as ⌘W closes the shown tab: the close checks, a
 * remembered entry for ⇧⌘T, and focus to the tile that took its space, recorded under `cause`.
 * Resolves false when the tiles don't hold it or the close was declined.
 */
export async function closeTabIn(
  scopeId: TileScopeId,
  cell: string,
  key: string,
  cause: LayoutCause,
): Promise<boolean> {
  const scope = scopeOf(scopeId);
  return !!scope && (await closeTabOf(scope, cell, key, { cause })).closed;
}

/** A file tab's ✕, or its unsaved dot: closes `key` of `scopeId`'s tile `cell` as ⌘W does, so
 *  ⇧⌘T reopens it. Focus moves only when it was on that tile. Resolves the close's result, or a
 *  refusal saying why it didn't happen. Null with the flag off or no tile on screen, so the bar's
 *  own close runs. */
export function closeTabInTiles(
  scopeId: TileScopeId,
  cell: string,
  key: string,
  { keepFocus = false }: KeepFocus = {},
): Promise<CloseResult> | null {
  const scope = scopeOf(scopeId);
  if (!scope || !leafWorkspaceIds(scope.layout.tree).includes(cell)) return null;
  const refocus = keepFocus ? holdsKeyboard(scope, cell) : scope.focused === cell;
  return closeTabOf(scope, cell, key, { refocus });
}

/**
 * `keepFocus`: the change is an agent's (a tile tool), not the person's own key or click, so it
 * never moves keyboard focus. Focus moves only when it was inside the tile the change takes away,
 * and then only to the tile beside it, as the person's own close would.
 */
type KeepFocus = { keepFocus?: boolean };

/** Whether keyboard focus is inside `cell` itself, in the DOM: not the tile-focus store, which
 *  keeps the last focused tile while the person types elsewhere (the right pane, a chat). */
function holdsKeyboard(scope: KeyScope, cell: string): boolean {
  return focusedCellInDom(scope.layout.cells) === cell;
}

/** ⌥⇧⌘W: closes the focused tile, as Close tile does. False with no tile of its own focused. */
export function closeFocusedTile(): boolean {
  const scope = scopeOf();
  const cell = focusedTile(scope);
  if (!scope || !cell) return false;
  if (!sayIfLocked(scope.id, cell)) void closeTileIn(scope.id, cell);
  return true;
}

/**
 * Close tile: every tab of `scopeId`'s tile `cell` closes as ⌘W closes one, after one ask for
 * them all (a cancel keeps the whole tile), and the tile beside takes its space and the focus.
 * One undo step, unless a shell ended with it (an ended shell has no terminal to bring back).
 * A workspace's own tile closes the same way from every place (its ×, Close tile, tile_close):
 * its tabs fold into the workspace, which stays open in the strip (`closeWorkspaceTile`).
 * Resolves false when the tiles don't hold `cell`, or the close was declined.
 */
export async function closeTileIn(
  scopeId: TileScopeId,
  cell: string,
  { asked: alreadyAsked = false, keepFocus = false }: { asked?: boolean } & KeepFocus = {},
): Promise<boolean> {
  if (groupLockProblem(scopeId, cell)) return false;
  if (scopeOf(scopeId, { workspacesOnly: true })?.workspaces.has(cell)) {
    return closeWorkspaceTile(scopeId, cell, { focus: !keepFocus });
  }
  const scope = scopeOf(scopeId);
  if (!scope) return false;
  if (!leafWorkspaceIds(scope.layout.tree).includes(cell)) return false;
  // An agent's close moves focus only when the person was in this tile.
  const mayRefocus = !keepFocus || holdsKeyboard(scope, cell);
  const keys = tabsOf(scope.layout.cells, cell).keys;
  // A minimized group asked for its tabs before it came back to close.
  if (!alreadyAsked && !(await beforeClose(keys, { ask: confirmEnd })).closed) return false;
  const before = tileLayoutOf(scopeId);
  const cause: LayoutCause = { gesture: "sizes.closeTile" };
  // One ⇧⌘T entry for the whole tile, at its place now, with every tab a reopen can bring back
  // (an ended shell has no terminal to): the tabs' own closes keep none.
  const whole = closeTile(scope.layout, cell)?.entry;
  let closed = false;
  const left: string[] = [];
  for (const key of keys) {
    // A tile is named for a tab of its own: with that tab gone it goes by another.
    const now = scopeOf(scopeId);
    const at = now && cellHoldingKey(now.layout, key);
    if (!now || !at) continue;
    // Each close keeps focus in the tile, and the one that empties it, whichever tab that is (one
    // may go meanwhile), passes it to the tile that takes its space.
    const refocus = mayRefocus;
    const one = await closeTabOf(now, at, key, {
      cause,
      confirm: true,
      record: false,
      refocus,
      remember: false,
    });
    closed ||= one.closed;
    if (one.closed && reopenable(key)) left.push(key);
  }
  // The whole tile went: one entry brings it back. A tab that refused kept the tile: each tab that
  // left comes back where it was, as its own close would have kept it.
  const now = scopeOf(scopeId);
  const gone = now && !keys.some((key) => cellHoldingKey(now.layout, key));
  const entries: ClosedEntry[] =
    gone && whole?.kind === "tile"
      ? left.length > 0
        ? [{ ...whole, tabs: left, active: left.includes(whole.active) ? whole.active : left[0] }]
        : []
      : left.map((tab) => ({ kind: "tab", tileKey: cell, index: keys.indexOf(tab), tab }));
  if (now && entries.length > 0) {
    const closes: KitOp[] = entries.map((entry) => ({ op: "remember", entry }));
    commit(now, now.layout, cause, undefined, { record: false, closes });
  }
  if (closed && !keys.some((key) => tileKindOf(key) === "shell")) {
    recordTileLayoutChange(scopeId, before);
  }
  return closed;
}

/** The scopes of `teamKey`'s tiles: its foreground, then the own tree of each of its workspaces
 *  a slot area shows. */
function scopesOfTeam(teamKey: string): TileScopeId[] {
  const trees = Object.keys(useViewerStore.getState().workspaceTileLayout);
  return [teamKey, ...trees.filter((id) => teamOfScope(id) === teamKey)];
}

/** The scope of `scopeId`'s team whose tiles hold `key` as a tab, `scopeId` itself first, and
 *  the cell that holds it. A tile is in one scope of a team at most. Null when none holds it. */
function scopeHoldingKey(
  scopeId: TileScopeId,
  key: string,
  { anyTree = true } = {},
): { scope: KeyScope; cell: string } | null {
  const others = scopesOfTeam(teamOfScope(scopeId)).filter((id) => id !== scopeId);
  for (const id of [scopeId, ...others]) {
    const scope = scopeOf(id, { anyTree });
    const cell = scope && cellHoldingKey(scope.layout, key);
    if (scope && cell) return { scope, cell };
  }
  return null;
}

/** Where `key` is live already, so an open makes no second copy (a tile is live in one place):
 *  the scope of `scopeId`'s team whose tiles hold it, "window" when another window holds it, or
 *  null. */
export function liveCopyOf(scopeId: TileScopeId, key: string): TileScopeId | "window" | null {
  const held = scopeHoldingKey(scopeId, key);
  if (held) return held.scope.id;
  const teamKey = teamOfScope(scopeId);
  const item = itemKeyOfTileTab(teamKey, key);
  return item && satelliteHolds(teamKey, item.id) ? "window" : null;
}

/** The scope of `scopeId`'s team whose tiles hold `key` as a tab, or null when none does. */
export function scopeHoldingKeyId(scopeId: TileScopeId, key: string): TileScopeId | null {
  return scopeHoldingKey(scopeId, key)?.scope.id ?? null;
}

/** Whether `key` is open in a tile of scope `scopeId`'s team, in any of its scopes. */
export function isKeyInTiles(scopeId: TileScopeId, key: string): boolean {
  return scopeHoldingKey(scopeId, key) !== null;
}

/**
 * Places each of `keys` that no tile of scope `scopeId`'s team holds, in order, by `placeKey`'s
 * rule, in one commit that is no undo step and moves no focus: the right bar's pins coming back
 * into the tiles. With no tree the first key is the one tile; a tree of workspaces alone takes
 * them as tabs of the current workspace. Says which keys it placed, which a tile already held,
 * and which no tile had room for. Null with the keys off.
 */
export function placeKeysInTiles(
  scopeId: TileScopeId,
  keys: readonly string[],
): { placed: string[]; held: string[]; full: string[] } | null {
  const scope = scopeOf(scopeId, { empty: true, workspacesOnly: true });
  if (!scope) return null;
  const { recent } = focusOfTeam(useTileFocus.getState().byTeam, scopeId);
  const join = currentWorkspaceOf(scope, recent);
  const teamKey = teamOfScope(scopeId);
  const placed: string[] = [];
  const held: string[] = [];
  const full: string[] = [];
  let layout = scope.layout;
  for (const key of keys) {
    // A file another window holds stays there, as `tryOpenKeyInTiles` leaves it, unfocused.
    const item = itemKeyOfTileTab(teamKey, key);
    if (
      cellHoldingKey(layout, key) ||
      scopeHoldingKey(scopeId, key) ||
      (item && satelliteHolds(teamKey, item.id))
    ) {
      held.push(key);
      continue;
    }
    const next = placeKey(layout, key, { focused: null }, scope.noOpens, join);
    if (!next) {
      full.push(key);
      continue;
    }
    layout = next.layout;
    placed.push(key);
  }
  // A key not yet open starts clean, as `tryOpenKeyInTiles` starts it.
  for (const key of placed) forgetFileTileState(key);
  if (placed.length > 0)
    commit(scope, layout, { gesture: "tile.open" }, undefined, { record: false, rebase: true });
  return { placed, held, full };
}

/** Closes `key` wherever it is in the tiles of scope `scopeId`'s team, after the same close checks
 *  as ⌘W. False when no tile holds it. */
export function closeKeyInTiles(scopeId: TileScopeId, key: string): boolean {
  const held = scopeHoldingKey(scopeId, key);
  if (!held) return false;
  void closeTabOf(held.scope, held.cell, key);
  return true;
}

async function closeTabOf(
  scope: KeyScope,
  cell: string,
  key: string,
  {
    cause = { gesture: "tile.closeKey" },
    refocus = true,
    confirm = false,
    record: recordAny = true,
    remember = true,
  }: {
    cause?: LayoutCause;
    refocus?: boolean;
    confirm?: boolean;
    record?: boolean;
    /** False: no ⇧⌘T entry of its own (Close tile keeps one for the whole tile). */
    remember?: boolean;
  } = {},
): Promise<CloseResult> {
  if (!closeKey(scope.layout, cell, key)) return NOT_HELD;
  // The focus move lands after the ask: still as an agent's when the close is one.
  const asCloser = deferOrigin();
  // The ask may wait: the close reads the tiles again after it, and closes only a tab still there.
  let left = null as { scope: KeyScope; closed: TileClose } | null;
  const leave = (record: boolean) => {
    // The scope the caller found: a tree of workspaces alone holds joined tabs too.
    const now = scopeOf(scope.id, { anyTree: true });
    const closed = now ? closeKey(now.layout, cell, key) : null;
    if (!now || !closed) return false;
    const gesture: KitOp | undefined =
      closed.entry.kind === "tile" ? { op: "closeToNeighbour", leafId: cell } : undefined;
    const closes: KitOp[] =
      remember && reopenable(key) ? [{ op: "remember", entry: closed.entry }] : [];
    // A close the caller records, of a tab no undo brings back (an ended shell): the steps carry
    // over it. A caller recording the whole change itself (Close tile) asks for neither.
    const rebase = recordAny && !record;
    commit(now, closed.layout, cause, gesture, { record, closes, renamed: closed.renamed, rebase });
    // The ask discarded its edits: the mark goes once the tab has left, then its tab state.
    if (tileKindOf(key) === "file") setTileFileDirty(key, false);
    forgetFileTileState(key);
    left = { scope: now, closed };
    return true;
  };
  if (isTerminalTileKey(key)) {
    // An ended shell has no terminal to bring back, so only an agent's close is undoable.
    const record = recordAny && tileKindOf(key) === "agent";
    const result = await closeTileTab(scope.teamKey, cell, key, {
      ask: confirmEnd,
      confirm,
      leave: () => leave(record),
    });
    if (!result.closed) return result;
  } else {
    const asked = await beforeClose([key], { ask: confirmEnd, confirm });
    if (!asked.closed) return asked;
    if (!leave(recordAny)) return NOT_HELD;
  }
  if (!left) return NOT_HELD;
  if (!refocus) return CLOSED;
  const { scope: now, closed } = left;
  // Focus stays in the tile, or passes to the one that took its space.
  const next = closed.entry.kind === "tile" ? closed.focus : closed.entry.tileKey;
  if (next) asCloser(() => focusCell({ ...now, layout: closed.layout }, next));
  return CLOSED;
}

/** Whether a tile of scope `scopeId`'s team, in any of its scopes, holds `key` as a tab, with
 *  tiles on. */
export function holdsTileTab(scopeId: TileScopeId, key: string): boolean {
  return scopeHoldingKey(scopeId, key, { anyTree: false }) !== null;
}

/** A tab `letTileTabGo` let go: the scope whose tiles held it, and what puts it back there. */
export interface LetGoTab {
  scopeId: TileScopeId;
  entry: ClosedEntry;
}

/**
 * Lets the tab `key` go from the tiles of scope `scopeId`'s team that hold it, in any of its
 * scopes, as it moves to another window: closed with no ask (the move refused an unsaved edit
 * before it got here), and neither recorded for undo nor remembered for ⇧⌘T (it moved; it did not
 * close). Returns what puts it back where it was, or null when no tile holds it.
 */
export function letTileTabGo(scopeId: TileScopeId, key: string): LetGoTab | null {
  const held = scopeHoldingKey(scopeId, key, { anyTree: false });
  const closed = held ? closeKey(held.scope.layout, held.cell, key) : null;
  if (!held || !closed) return null;
  const gesture: KitOp | undefined =
    closed.entry.kind === "tile" ? { op: "closeToNeighbour", leafId: held.cell } : undefined;
  commit(held.scope, closed.layout, { gesture: "tab.close" }, gesture, {
    record: false,
    renamed: closed.renamed,
    rebase: true,
  });
  return { scopeId: held.scope.id, entry: closed.entry };
}

/** Puts back a tab `letTileTabGo` let go, in the scope it left and where it was when it fits,
 *  with focus left as it is. False when it can't come back (it is open again, its scope is gone,
 *  or the tiles are off). */
export function takeTileTabBack({ scopeId, entry }: LetGoTab): boolean {
  const scope = scopeOf(scopeId, { anyTree: true });
  const reopened = scope && reopenClosed(scope.layout, entry, null, scope.noOpens);
  if (!scope || !reopened) return false;
  const leafId = entry.kind === "tab" ? entry.tab : reopened.cell;
  const moves = reopened.layout.tree !== scope.layout.tree;
  const gesture: KitOp | undefined = moves ? { op: "reopen", entry, leafId } : undefined;
  commit(scope, reopened.layout, { gesture: "tile.reopen" }, gesture, {
    record: false,
    rebase: true,
  });
  return true;
}

/** Where `moveTabToScope` puts a tab: `cell` of scope `scopeId`, joined as a tab (`center`) or in a
 *  new tile on a side of it. */
export interface TabHome {
  scopeId: TileScopeId;
  cell: string;
  side: "center" | TileEdgeSide;
}

/**
 * Moves the tab `key` from the tiles of its scope to `to` in another scope of the same team: let
 * go with no ask and no undo step (`letTileTabGo`), then placed, shown when `to` is a tile on
 * screen and kept unshown in a workspace's own tile. It is not one undo step: the two scopes'
 * layouts are undone apart. When the placement is refused the tab goes back where it was. The cell
 * map is the team's, so a workspace tile no tree shows takes it too. The tile it landed in, or
 * null with nothing changed.
 */
export function moveTabToScope(key: string, to: TabHome): string | null {
  const scope = scopeOf(to.scopeId, { anyTree: true });
  if (!scope || !holdsTileTab(to.scopeId, key)) return null;
  const letGo = letTileTabGo(to.scopeId, key);
  if (!letGo) return null;
  // The scope again, as the tab's leaving may have changed its tree.
  const now = scopeOf(to.scopeId, { anyTree: true });
  const { layout, workspaces } = now ?? scope;
  let next: TileLayout | null = null;
  let cell = to.cell;
  if (to.side !== "center") {
    const drop = sideDropOf(layout, workspaces, to.cell, key, { tileId: to.cell, side: to.side });
    next = drop?.layout ?? null;
    cell = drop?.cell ?? to.cell;
  } else {
    // Shown where it was moved, as in any group.
    const cells = openTab(layout.cells, to.cell, key);
    next = cells === layout.cells ? null : { ...layout, cells };
  }
  if (
    !now ||
    !next ||
    !commit(now, next, { gesture: "tile.moveTo" }, undefined, { record: false, rebase: true })
  ) {
    takeTileTabBack(letGo);
    return null;
  }
  return cell;
}

/** The leaf of `layout` whose cell holds `key` as a tab, or null. */
function cellHoldingKey(layout: TileLayout, key: string): string | null {
  return (
    leafWorkspaceIds(layout.tree).find((leaf) => tabsOf(layout.cells, leaf).keys.includes(key)) ??
    null
  );
}

/**
 * The open workspace of `teamKey` whose own tabs hold `key` while no tile on screen does: one that
 * neither main nor a slot area shows, its tabs kept in its cell. Null with the keys off, when a
 * tile on screen holds `key`, and when no workspace does.
 */
export function hiddenWorkspaceHolding(teamKey: string, key: string): Workspace | null {
  if (!tileKeysOn() || scopeHoldingKey(teamKey, key) !== null) return null;
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const workspaces = useViewerStore.getState().workspaces[teamKey] ?? [];
  return workspaces.find((w) => tabsOf(cells, w.id).keys.includes(key)) ?? null;
}

/** A tile key's name for the status line: a workspace's own name, else its tab's. */
function nameOf(scope: KeyScope, key: string): string {
  const workspace = useViewerStore.getState().workspaces[scope.teamKey]?.find((w) => w.id === key);
  return workspace ? workspaceOwnName(workspace) : tabFaceOfKey(key).name;
}

/** A workspace's own name: a named one's saved name, a generic one's label, else its story's. */
function workspaceOwnName(workspace: Workspace): string {
  if (workspace.kind === "named") return namedWorkspaceById(workspace.id)?.name ?? workspace.id;
  if (workspace.kind === "generic") return workspaceDisplayLabel(workspace);
  return workspace.storyId?.trim() || workspace.storyTitle?.trim() || workspace.id;
}

/** The groups scope `scopeId`'s file still holds minimized, oldest first. Minimize is gone: a
 *  group saved minimized comes back to its place when its file loads (`restoreMinimizedGroups`). */
function minimizedGroupsOf(scopeId: TileScopeId): MinimizedGroup[] {
  const list = closedOf(targetOfScope(useViewerStore.getState(), scopeId));
  return list.filter(isMinimizedEntry);
}

type MinimizedGroup = Extract<ClosedEntry, { kind: "tile" }> & { minimized: true };

/** The names of the groups on screen in `scope`, every tile alike: a rename, else a default no
 *  other group, open or minimized, has. A workspace's own tile defaults to its workspace's name. */
function groupNamesIn(scope: KeyScope): Map<string, string> {
  const parked = minimizedGroupsOf(scope.id).flatMap((g) => (g.name ? [g.name] : []));
  return groupNamesOf(
    scope.id,
    leafWorkspaceIds(scope.layout.tree),
    parked,
    undefined,
    // A workspace's own tile is named for its workspace until renamed.
    (cell) => (scope.workspaces.has(cell) ? nameOf(scope, cell) : undefined),
  );
}

/** One tile group as an agent reads it: `tile_list`'s row. A covered group names the group whose
 *  span covers it. A workspace's own tile is a group too (`kind: "workspace"`) whose terminals come
 *  first: each by its session, which the tool names by its handle. */
/** Why group `cell` of `scopeId` refuses a close, a whole move or a rename: a person locked it.
 *  Null when it isn't locked. Its tabs still come and go: the lock keeps the group, not them. */
export function groupLockProblem(scopeId: TileScopeId, cell: string): string | null {
  const scope = scopeOf(scopeId, { anyTree: true });
  if (!scope || !isGroupLocked(scope.id, cell)) return null;
  return lockedReason(groupNamesIn(scope).get(cell) ?? cell);
}

/** For the person's own key: says on the status line why a locked group didn't act, and whether
 *  it is locked. */
function sayIfLocked(scopeId: TileScopeId, cell: string): boolean {
  const problem = groupLockProblem(scopeId, cell);
  if (problem) postStatusLine({ kind: "info", text: problem });
  return problem !== null;
}

/** Lock group / Unlock group: only the person's choice, never an agent's or the app's. False for
 *  a tile that is no group on screen. */
export function setGroupLocked(scopeId: TileScopeId, cell: string, on: boolean): boolean {
  const scope = scopeOf(scopeId, { anyTree: true });
  if (!scope || !groupNamesIn(scope).has(cell)) return false;
  useTileGroupNames.getState().lock(scope.id, cell, on);
  return true;
}

export interface TileGroupRow {
  tileId: string;
  name: string;
  nameIsDefault: boolean;
  coveredBy?: string;
  /** A person locked it: it doesn't close, move whole or rename until they unlock it. */
  locked?: true;
  kind?: "workspace";
  terminals?: Array<{ session: string; name: string }>;
}

/** The groups of scope `scopeId`, on screen in tree order and then the covered ones, each after
 *  the group covering it. Null with the tile keys off or no tile layout there. */
export function tileGroupsOf(scopeId: TileScopeId = focusedScopeId()): TileGroupRow[] | null {
  const scope = scopeOf(scopeId, { anyTree: true });
  if (!scope) return null;
  const renamed = renamesOf(scope.id, leafWorkspaceIds(scope.layout.tree));
  const state = useViewerStore.getState();
  const open = [...groupNamesIn(scope)].map(
    ([tileId, name]): TileGroupRow => ({
      tileId,
      name,
      nameIsDefault: renamed[tileId] === undefined,
      ...(isGroupLocked(scope.id, tileId) ? { locked: true as const } : {}),
      ...(scope.workspaces.has(tileId)
        ? {
            kind: "workspace" as const,
            terminals: selectWorkspaceTabs(state, scope.teamKey, tileId).map((tab) => ({
              session: tab.id,
              name: tab.name,
            })),
          }
        : {}),
    }),
  );
  const names = coveredNamesIn(scope);
  const renamedCovered = renamesOf(scope.id, [...names.keys()]);
  const covered = spanStepsOf(scope.id, scope.layout.tree).flatMap((step) =>
    (step.covered ?? []).map(({ cell }) => ({
      tileId: cell,
      name: names.get(cell) ?? cell,
      nameIsDefault: renamedCovered[cell] === undefined,
      coveredBy: groupNamesIn(scope).get(step.cell) ?? step.cell,
    })),
  );
  return [...open, ...covered];
}

/** The names of the groups `scope`'s spans cover, as a group is named: its rename, else a default
 *  no group on screen has. */
function coveredNamesIn(scope: KeyScope): Map<string, string> {
  const covered = spanStepsOf(scope.id, scope.layout.tree).flatMap((step) =>
    (step.covered ?? []).map((group) => group.cell),
  );
  return groupNamesOf(scope.id, covered, groupNamesIn(scope).values());
}

/** The groups `cell` of `scopeId` covers now, newest first, by their group names, for its cover
 *  chip. Empty with nothing covered. */
export function coveredGroupsOf(
  scopeId: TileScopeId,
  cell: string,
): { cell: string; name: string }[] {
  const scope = scopeOf(scopeId, { anyTree: true });
  if (!scope) return [];
  const names = coveredNamesIn(scope);
  return coveredBy(scope.id, scope.layout.tree, cell).map(({ group }) => ({
    cell: group.cell,
    name: names.get(group.cell) ?? group.cell,
  }));
}

/** The name group `cell` of scope `scopeId` shows in menus and chips: its rename, else its
 *  default. Null for a tile that is not a group on screen. */
export function groupNameOfTile(scopeId: TileScopeId, cell: string): string | null {
  const scope = scopeOf(scopeId, { anyTree: true });
  return (scope && groupNamesIn(scope).get(cell)) ?? null;
}

/** What a group rename did: the name now shown, or why nothing changed. */
export type GroupRenameResult =
  | { ok: true; name: string; nameIsDefault: boolean }
  | { ok: false; reason: string };

/**
 * Names group `cell` of scope `scopeId` `name`; an empty name puts its default back. One layout
 * undo step, by `by` (the person by default). Never moves focus. A name another group has, or a
 * tile that is no group on screen, changes nothing.
 */
export function renameTileGroup(
  scopeId: TileScopeId,
  cell: string,
  name: string,
  by: LayoutActor = PERSON,
): GroupRenameResult {
  const scope = scopeOf(scopeId, { anyTree: true });
  if (!scope) return { ok: false, reason: "tiles are off" };
  if (!groupNamesIn(scope).has(cell)) {
    return {
      ok: false,
      reason: `${cell} is not a group on screen (restore a minimized one first)`,
    };
  }
  const locked = groupLockProblem(scope.id, cell);
  if (locked) return { ok: false, reason: locked };
  const next = name.trim();
  const problem = tileGroupNameProblem(next);
  if (problem) return { ok: false, reason: problem };
  // Read before the rename: a rename is placed ahead of the defaults, so read after it the group
  // whose default it takes would show a `#2` of it, renamed without being asked.
  const others = [...groupNamesIn(scope), ...coveredNamesIn(scope)].filter(([id]) => id !== cell);
  if (next !== "" && others.some(([, label]) => label === next)) {
    return { ok: false, reason: `another group is already named ${next}` };
  }
  const names = useTileGroupNames.getState();
  const before = snapshot(scope, scope.layout);
  names.set(scope.id, cell, next === "" ? null : next);
  const mine = groupNamesIn(scope).get(cell) ?? next;
  recordLayoutChange(before, snapshot(scope, scope.layout), by);
  return { ok: true, name: mine, nameIsDefault: next === "" };
}

/** The group of scope `scopeId` that `tileId` or the exact `name` names; why none, or more than
 *  one, does. */
export function findTileGroup(
  scopeId: TileScopeId,
  { tileId, name }: { tileId?: string; name?: string },
): { ok: true; group: TileGroupRow } | { ok: false; reason: string } {
  if (!tileId && !name) return { ok: false, reason: "give a tileId or a name" };
  const groups = tileGroupsOf(scopeId);
  if (!groups) return { ok: false, reason: "tiles are off or no tile is on screen" };
  const hits = groups.filter((g) => (tileId ? g.tileId === tileId : g.name === name));
  if (hits.length === 0) {
    return { ok: false, reason: `no group ${tileId ? `with tileId ${tileId}` : `named ${name}`}` };
  }
  if (hits.length > 1) return { ok: false, reason: `more than one group is named ${name}` };
  return { ok: true, group: hits[0] };
}

/**
 * Puts every group scope `scopeId`'s file still holds minimized back in its place, else beside
 * the first tile, with its tabs: minimize is gone, so a file saved with one opens with it on
 * screen. Unrecorded and unfocused. One that can't come back is forgotten. False with none.
 */
export function restoreMinimizedGroups(scopeId: TileScopeId): boolean {
  const waiting = minimizedGroupsOf(scopeId);
  if (waiting.length === 0) return false;
  for (const entry of waiting) {
    const scope = scopeOf(scopeId, { anyTree: true });
    if (!scope) return false;
    if (reopenEntry(scope, entry, [], { record: false, focus: false }) !== null) continue;
    commit(scope, scope.layout, { gesture: "tile.reopen" }, undefined, {
      record: false,
      closes: [{ op: "forget", entry }],
    });
  }
  return true;
}

/**
 * A tile pin's click: `key` shown and focused: an open tile shows it where it is, and one not open
 * opens as a tab of the focused tile (the agent's own, when its chat was clicked). False with
 * tiles off.
 */
export function openPinnedTile(scopeId: TileScopeId, key: string): boolean {
  return openKeyInTiles(scopeId, key);
}

/**
 * ⇧⌘T with tiles: reopens what closed last in this workspace or group where it was, a tab in its
 * tile at its place, a tile at its place and size in the split it left, and focuses it. A tab whose
 * tile is gone opens in the focused tile; a tile whose place no longer fits opens beside the first.
 * An agent's comes back on its live session. Pressed again it walks back through what closed,
 * with no tile left on screen too. False when nothing here is remembered, so today's reopen runs.
 */
export function reopenLastClosed(): boolean {
  const scope = scopeOf(undefined, { anyTree: true });
  if (!scope) return false;
  const cause: LayoutCause = { gesture: "tile.reopen" };
  const list = closedOf(targetOfScope(useViewerStore.getState(), scope.id));
  // What can't reopen (all of it open again, or no room) is skipped and forgotten.
  const skipped: KitOp[] = [];
  // A minimized group waits in the bottom bar, where it is restored from, not walked back to.
  for (const entry of [...list].reverse().filter((e) => !isMinimizedEntry(e))) {
    if (reopenEntry(scope, entry, skipped)) return true;
    skipped.push({ op: "forget", entry });
  }
  if (skipped.length > 0) commit(scope, scope.layout, cause, undefined, { closes: skipped });
  return false;
}

/**
 * Reopens `entry` in `scope` as ⇧⌘T does: committed with the `skipped` forgets, focused and
 * announced. The cell it came back as, or null when nothing reopens (the caller forgets it).
 */
function reopenEntry(
  scope: KeyScope,
  entry: ClosedEntry,
  skipped: readonly KitOp[],
  { record = true, focus = true } = {},
): string | null {
  const cause: LayoutCause = { gesture: "tile.reopen" };
  const reopened = reopenClosed(scope.layout, entry, focusedTile(scope), scope.noOpens);
  if (!reopened) return null;
  // What comes back starts clean, however it closed; a tab open again elsewhere keeps its state.
  const back =
    entry.kind === "tab" ? [entry.tab] : tabsOf(reopened.layout.cells, reopened.cell).keys;
  for (const key of back) forgetFileTileState(key);
  // The ref it puts back: a tab's own, or the tile's it comes back named for.
  const leafId = entry.kind === "tab" ? entry.tab : reopened.cell;
  const op: KitOp = { op: "reopen", entry, leafId };
  // A minimized group comes back under the name it waited under.
  if (entry.kind === "tile" && entry.minimized && entry.name) {
    if (!isDefaultGroupName(reopened.cell, entry.name, entry.tabs)) {
      useTileGroupNames.getState().set(scope.id, reopened.cell, entry.name);
    }
  }
  // A tab back in a tile changes no tree, so its reopen rides with the forgets.
  const moves = reopened.layout.tree !== scope.layout.tree;
  commit(scope, reopened.layout, cause, moves ? op : undefined, {
    record,
    closes: moves ? skipped : [...skipped, op],
  });
  reopenFoldedTabs(scope.teamKey, scope.layout, reopened.layout);
  if (focus) focusCell({ ...scope, layout: reopened.layout }, reopened.cell);
  announceReopen(op, scope, entry, reopened);
  return reopened.cell;
}

/**
 * Says what came back once the store has the reopen: where it is when the file took it as sent;
 * only its name when it was replayed on a newer head, where the head decides its place; that it
 * couldn't when the save was dropped.
 */
function announceReopen(
  op: KitOp,
  scope: KeyScope,
  entry: ClosedEntry,
  reopened: NonNullable<ReturnType<typeof reopenClosed>>,
): void {
  const say = (text: string) => {
    postStatusLine({ kind: "announcement", text });
  };
  const name = nameOf(
    scope,
    entry.kind === "tab" ? entry.tab : tabsOf(reopened.layout.cells, reopened.cell).active,
  );
  const placed = whenPlaced(op);
  if (!placed) return say(reopenedText(scope, entry, reopened));
  void placed.then((outcome) => {
    if (outcome === "placed") say(reopenedText(scope, entry, reopened));
    else if (outcome === "replayed") say(`Reopened ${name}`);
    else say(`Couldn't reopen ${name}`);
  });
}

function reopenedText(
  scope: KeyScope,
  entry: ClosedEntry,
  reopened: NonNullable<ReturnType<typeof reopenClosed>>,
): string {
  const where = reopened.exact ? " where it was" : "";
  if (entry.kind === "tab")
    return `Reopened ${nameOf(scope, entry.tab)}${where}, in ${nameOf(scope, reopened.cell)}`;
  const name = nameOf(scope, tabsOf(reopened.layout.cells, reopened.cell).active);
  const [first, ...more] = reopened.beside;
  if (!first || !reopened.side) return `Reopened ${name}${where}`;
  const beside = more.length
    ? `${nameOf(scope, first)} and the tiles with it`
    : nameOf(scope, first);
  return `Reopened ${name}${where}, ${reopened.side} ${beside}`;
}
