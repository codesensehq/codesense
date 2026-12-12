// SPDX-License-Identifier: MIT
/**
 * The tiles' one drag, from a press on a tab, on a tab bar's empty part (the tile), along a
 * tab's own bar or on a terminal's caption in a workspace tile's panes, to its drop. With the tiles flag off nothing starts. The kit's controller
 * (`tile-drag.ts`) follows the pointer; the zones come from the kit's rule over the tiles as
 * drawn (`dragZoneTiles`, `resolveZoneAt`), and the drop runs the kit's op (`dropAt`, `moveTab`)
 * on the layout as it is at the drop. A tab or a tile dragged over a workspace tile's bar joins
 * that tile at the bar's gap (`dropOnBar`), the bar marking the gap while it hovers.
 *
 * While the drag is live it holds the status line and posts the zone under the pointer as the
 * hint ("Join as tab: board.html"). Nothing is written until the drop. Esc, a lost pointer, the
 * window losing focus or any change to the layout under the drag (a tile closed, a tab moved by
 * an agent, a dragged terminal ending, exiting or hidden) cancels it: the hint goes, the status
 * line comes back, nothing moves.
 *
 * A terminal from a workspace on another machine joins none of these tiles, which are all this
 * Mac's: it is offered no zone, and the hint says where it can go. A one-tab tile dragged to the
 * window's right edge, while a pinned edge is in the window, pins there (`pinTileToEdge`); a tab
 * dragged there is refused, as only a tile is pinned.
 *
 * A drop commits once through `commitTileLayout`, which records one layout undo step, focuses
 * what moved and posts one status line saying where it went, with Undo for 10 s. A terminal moves
 * through the one open of a terminal into a tile (`openTerminalInTile`), the same session, and
 * records its step once its host has tagged it tiled and its tile shows it; a move its host
 * rejects records nothing. Its Undo puts the layout back and the terminal in its home's tray.
 */
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { machineLabelOf, UNKNOWN_MACHINE_LABEL } from "@/features/machines/lib/machine-offline";
import { pinEdgeSlot } from "@/features/viewer/lib/pin-edge-slot";
import { runningSessionOfAgentKey } from "@/features/viewer/lib/session-of-agent-key";
import { getTileDragView, setTileDragView } from "@/features/viewer/lib/tile-drag-state";
import {
  commitTileLayout,
  focusTileCell,
  groupLockProblem,
  recordTileLayoutChange,
  tileLayoutOf as layoutOf,
  tileNameOf,
  undoTileLayout,
  workspaceLeavesOf,
} from "@/features/viewer/lib/tile-key-actions";
import { pinKeyOf, pinTileToEdge } from "@/features/viewer/lib/tile-menu-moves";
import {
  fileAreaBarEl,
  FILE_AREA_CELL,
  FILE_AREA_SHOW_ATTR,
  reorderFileAreaTab,
  sendFileAreaTabAway,
  takeTabIntoFileArea,
} from "@/features/shell/file-area/file-area";
import { sayWhySendRefused, sendRefusalOf } from "@/features/shell/file-area/file-area-send";
import { droppedBeside, movedText } from "@/features/viewer/lib/tile-move-hint";
import { onceTerminalShown } from "@/features/viewer/lib/tile-shown-wait";
import {
  openTerminalInTile,
  returnToTray,
  type TileTarget,
} from "@/features/viewer/lib/tile-terminals";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { teamOfScope } from "@/features/viewer/lib/tile-scope";
import { isRemoteWorkspace } from "@/shared/lib/workspace-location";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import {
  clearStatusLine,
  holdStatusLine,
  postStatusLine,
  releaseStatusLine,
  STATUS_LINE_HINT_KEY,
} from "@/shared/stores/status-line-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  selectScopeTileRoot,
  useViewerStore,
  type ViewerState,
} from "@/shared/stores/viewer-store";
import type { LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import { sameTree } from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import {
  beginTileDrag,
  reorderGap,
  reorderIndex,
  type DragPoint,
  type TileDragHandle,
} from "@/shared/tiling/tile-drag";
import {
  dragZoneTiles,
  dropAt,
  dropOnBar,
  type TileDragSource,
  type TileDropZone,
} from "@/shared/tiling/tile-drops";
import { takeTab, type TileLayout } from "@/shared/tiling/tile-keys";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { moveTab, tabsOf } from "@/shared/tiling/tile-tabs";
import {
  EDGE_SPLIT,
  resolveZoneAt,
  zoneLabel,
  type DragZoneHit,
  type TileDropSide,
  type ZoneRect,
  type ZoneTile,
} from "@/shared/tiling/zones";

import { pinEdgeBand, pinEdgeZoneAt, type PinEdgeHit } from "@/features/shell/lib/pin-edge-zone";
import { FILE_AREA_DEFAULT_SPLIT, isFileAreaOpen } from "@/shared/stores/file-area-state";

/** A press that may become a tile drag. */
export interface TileDragPress {
  teamKey: string;
  /** The tree the press is in, when it is a slot workspace's own, not the team's. */
  scopeId?: string;
  source: TileDragSource;
  pointerId: number;
  x: number;
  y: number;
  /** The tab bar pressed in: a tab moved along it reorders. */
  bar: HTMLElement | null;
  /** A terminal's own reorder, for a terminal pressed in its workspace tile's bar: dropped back on
   *  that bar, before the bar's tab `gap` (of `tabs`, the bar's keys in order), it moves there
   *  rather than splitting off as a tile. */
  onReorder?(tabs: readonly string[], gap: number): void;
  /** What the drag holds, by name, when its key alone doesn't say (a terminal's tab name). */
  name?: string;
  /** Why this drag can drop nowhere, when the press itself says so: the drag still follows the
   *  pointer, with the reason as its hint, and says it again at the drop. */
  refusal?: string;
}

/** The drag now live, so a second press ends the first. */
let current: TileDragHandle | null = null;

/** Each tile's box on screen: a tile's shown frame, a workspace's body. A tile not drawn (a
 *  rail, a hidden team's) has none. */
function tileRects(layout: TileLayout): Map<string, ZoneRect> {
  const rects = new Map<string, ZoneRect>();
  for (const id of leafWorkspaceIds(layout.tree)) {
    const cell = CSS.escape(id);
    const el =
      queryShown(`[data-tile-body][data-tile-shown="true"] [data-tile-frame="${cell}"]`) ??
      queryShown(`[data-tile-body="${cell}"][data-tile-shown="true"]`);
    const r = el?.getBoundingClientRect();
    if (r && r.width > 0 && r.height > 0)
      rects.set(id, { left: r.left, top: r.top, width: r.width, height: r.height });
  }
  return rects;
}

/** The sides a drag of `source` can't drop on: every group takes a dropped tab, a group's tabs
 *  or a terminal, a workspace's tile too (after its terminals), as Move to ▸ does. Only a
 *  workspace's whole tile joins no other group: its terminals stay its own. A locked group's
 *  whole tile drops nowhere: it keeps its place until the person unlocks it. */
function blockedOf(teamKey: string, source: TileDragSource) {
  const whole = source.kind === "tile";
  if (whole && groupLockProblem(teamKey, source.cell)) return () => EVERY_SIDE;
  const workspace = whole && workspaceLeavesOf(teamKey).has(source.cell);
  return (tileId: string): readonly TileDropSide[] =>
    workspace && tileId !== source.cell ? ["center"] : [];
}

const EVERY_SIDE: readonly TileDropSide[] = ["left", "right", "top", "bottom", "center"];

/** The session a terminal key names: a shell's own, an agent's running one. */
function sessionOfKey(key: string): string | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind === "shell") return ref.tabId;
  if (ref?.kind !== "agent") return null;
  return runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
}

/** Where a terminal key is listed and whether it exited, so any change to it (an end, an exit
 *  in place, a Hide) cancels a drag of it; null for a tab or a tile. */
function stateOfSource(s: ViewerState, source: TileDragSource): string | null {
  if (source.kind !== "terminal") return null;
  const session = sessionOfKey(source.key);
  for (const layout of Object.values(s.terminalLayout.byKey)) {
    const lists = { strip: layout.tabs, hidden: layout.hiddenTabs, tile: layout.tiledTabs };
    for (const [where, tabs] of Object.entries(lists)) {
      const tab = tabs?.find((t) => t.sessionId === session);
      if (tab) return tab.exit ? `${where}, exited` : where;
    }
  }
  return "gone";
}

/** What the drag holds, by name. */
function nameOfSource(teamKey: string, layout: TileLayout, source: TileDragSource): string {
  const key = source.kind === "tile" ? tabsOf(layout.cells, source.cell).active : source.key;
  return tileNameOf(teamKey, key);
}

interface BarTab {
  key: string;
  left: number;
  right: number;
}

/** The tabs a bar draws, in order, and its box. */
function barTabs(bar: HTMLElement): { rect: DOMRect; tabs: BarTab[] } {
  const tabs = [...bar.querySelectorAll<HTMLElement>("[data-tile-tab]")].map((el) => {
    const r = el.getBoundingClientRect();
    return { key: el.dataset.tileTab ?? "", left: r.left, right: r.right };
  });
  return { rect: bar.getBoundingClientRect(), tabs };
}

/** Another tile's bar a tab or a tile can join, by its cell: a workspace tile's, whose centre
 *  refuses a join. */
interface JoinBar {
  /** The tree the bar's tile is in. */
  scope: string;
  cell: string;
  rect: DOMRect;
  tabs: BarTab[];
}

/** The workspace tiles' bars `source` can join as drawn, in each of `layouts`: a terminal, a file,
 *  a chat or an agent tab joins any other workspace tile's bar that takes it (not a full one); a
 *  workspace's own tile (the workspace itself) joins none. A bar that would refuse is never
 *  offered, so its hint never says Join. */
function joinBars(
  teamKey: string,
  layouts: ReadonlyMap<string, TileLayout>,
  source: TileDragSource,
): JoinBar[] {
  const workspaces = workspaceLeavesOf(teamKey);
  // A workspace's own tab, its terminals' strip, is no tab of its group.
  if (source.kind === "tab" && source.key === source.cell && workspaces.has(source.cell)) return [];
  const bars: JoinBar[] = [];
  for (const [scope, layout] of layouts) {
    for (const cell of leafWorkspaceIds(layout.tree)) {
      if (cell === source.cell || !workspaces.has(cell)) continue;
      const end = tabsOf(layout.cells, cell).keys.length;
      if (source.kind !== "terminal" && !dropOnBar(layout, source, cell, end)) continue;
      const frame = queryShown(
        `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${CSS.escape(cell)}"]`,
      );
      const bar = frame?.querySelector<HTMLElement>(":scope > [data-testid='tile-tab-bar']");
      if (bar) bars.push({ scope, cell, ...barTabs(bar) });
    }
  }
  return bars;
}

/** The place among `cell`'s tabs of a gap in its bar: before the first of its tabs the bar draws
 *  past the gap (a workspace's own terminals' tabs are not its tabs), else after the last. */
function barIndex(layout: TileLayout, bar: JoinBar, gap: number): number {
  const { keys } = tabsOf(layout.cells, bar.cell);
  const next = bar.tabs.slice(gap).find((t) => t.key !== bar.cell && keys.includes(t.key));
  return next ? keys.indexOf(next.key) : keys.length;
}

const inside = (r: DOMRect, p: DragPoint) =>
  p.x >= r.left && p.x < r.right && p.y >= r.top && p.y < r.bottom;

const windowRect = (): ZoneRect => ({
  left: 0,
  top: 0,
  width: window.innerWidth,
  height: window.innerHeight,
});

/** Why a tab dragged to the pinned edge drops nothing there. */
const PIN_TILE_ONLY = "Only a tile can be pinned.";

/** Why a terminal from workspace `cell` joins none of these tiles, or null. The tiles are all
 *  this Mac's, and a terminal running on another machine joins only that machine's tiles. */
function remoteRefusalOf(teamKey: string, cell: string, name: string): string | null {
  const record = useViewerStore.getState().workspaces[teamKey]?.find((w) => w.id === cell);
  if (!isRemoteWorkspace(record)) return null;
  const machine = machineLabelOf(record.location.machineId);
  // A machine no loaded list names is "a remote machine": its tiles are "that machine's".
  const tilesOf = machine === UNKNOWN_MACHINE_LABEL ? "that machine's" : machine;
  return `${name} runs on ${machine}, so its tab joins only ${tilesOf} tiles. Move to New Window opens it in its own window.`;
}

/** Where a point drops: a gap in the source's own bar, a zone, or the pinned edge. */
interface DragTarget {
  gap: number | null;
  /** Another tile's bar the drag would join, at `gap`. */
  join: JoinBar | null;
  zone: DragZoneHit | null;
  tiles: ZoneTile[];
  pin: PinEdgeHit;
  /** `gap` is among the file area's tabs, not the source's own bar or another tile's. */
  area?: boolean;
  /** `area` is the closed area's band in the top row, which has no strip to mark a gap in. */
  band?: boolean;
}

/** The scopes a drag from outside every tree can drop in: the team's foreground and the own tree
 *  of each workspace a slot area shows. */
function dropScopesOf(teamKey: string): string[] {
  const state = useViewerStore.getState();
  const slots = Object.keys(state.workspaceTileLayout).filter(
    (id) => teamOfScope(id) === teamKey && state.workspaceTileLayout[id] !== null,
  );
  return [teamKey, ...slots];
}

/** The file area's tab bar as drawn, or null while it draws none. */
function fileAreaBar(): HTMLElement | null {
  return fileAreaBarEl();
}

/** The drop band's labelled width: a narrower band shows no label, and the status line names the
 *  drop. */
const AREA_BAND_LABEL_PX = 96;
const AREA_BAND_INSET = 4;
/** The band's height with no top bar: the row it took its height from. */
const NO_TOP_BAR_BAND_PX = 40;

/** The closed file area as a drop target: the band in the top row over main's right half, where
 *  the area's tabs sit once it opens, its hit box (the whole row over that half) and the outline of
 *  the space the area takes. With no top bar (`useNoTopBar`) the band is the top of that half
 *  itself, as tall as the row was. Null while the area shows, or the row isn't drawn. */
interface AreaBand {
  rect: ZoneRect;
  hit: DOMRect;
  landing: ZoneRect;
  label: string;
}

function closedAreaBand(teamKey: string, pinned: boolean, hasShowButton: boolean): AreaBand | null {
  const state = useViewerStore.getState();
  // A hidden area takes the band too where its "‹n› tabs" button is gone (no top bar): a drop
  // shows it again with the file as its active tab.
  const hiddenHere = state.fileArea.hidden && !hasShowButton;
  if (isFileAreaOpen(state.fileArea) && !hiddenHere) return null;
  const row = document.querySelector<HTMLElement>("[data-testid='main-file-area-row']");
  const title = document.querySelector<HTMLElement>("[data-testid='title-bar']");
  const r = row?.getBoundingClientRect();
  const t = title ? title.getBoundingClientRect() : r && { top: r.top, height: NO_TOP_BAR_BAND_PX };
  if (!r || !t || r.width <= 0 || t.height <= 0) return null;
  // The area fills main with no workspace open, else it takes main's right share of the row.
  const noWorkspace = (state.workspaces[teamKey]?.length ?? 0) === 0;
  const left = noWorkspace
    ? r.left
    : r.left + (state.fileArea.split ?? FILE_AREA_DEFAULT_SPLIT) * r.width;
  // With a pinned edge in the window the band stops where its band starts.
  const right = pinned ? Math.min(r.right, pinEdgeBand(windowRect()).left) : r.right;
  const width = right - left - AREA_BAND_INSET;
  if (width <= 0) return null;
  const x = left + AREA_BAND_INSET;
  return {
    rect: {
      left: x,
      top: t.top + AREA_BAND_INSET,
      width,
      height: t.height - 2 * AREA_BAND_INSET,
    },
    hit: new DOMRect(left, t.top, right - left, t.height),
    landing: {
      left: x,
      top: r.top + AREA_BAND_INSET,
      width: r.right - AREA_BAND_INSET - x,
      height: r.height - 2 * AREA_BAND_INSET,
    },
    label: width >= AREA_BAND_LABEL_PX ? "Move to file area" : "",
  };
}

/** The key a drag of `source` would put in the file area: a file or an agent, as a tab or as a
 *  tile holding that one tab; null for anything else, a workspace and a terminal included. */
function fileAreaKeyOf(teamKey: string, layout: TileLayout, source: TileDragSource): string | null {
  if (source.kind === "terminal" || source.kind === "outside") return null;
  // A workspace's tile drags whole, never into the area; a file tab joined into its bar does.
  if (source.kind === "tile" && workspaceLeavesOf(teamKey).has(source.cell)) return null;
  const { keys, active } = tabsOf(layout.cells, source.cell);
  if (source.kind === "tile" && keys.length !== 1) return null;
  const key = source.kind === "tab" ? source.key : active;
  const kind = tileRefOfKey(key)?.kind;
  return (kind === "file" || kind === "agent") && sendRefusalOf(key) === null ? key : null;
}

/** The cursor while a tab is carried to somewhere it can go. */
const MOVE_CURSOR = "move";

/** Why a drag of the file area's tab leaves nowhere to drop, shown with the not-allowed cursor. */
const NOT_ALLOWED_CURSOR = "not-allowed";

/** Why a drop on no zone and no bar moves nothing. */
const NOWHERE_TO_DROP =
  "Nothing to drop on here: a tab joins another group's tab bar, or splits off at a tile's edge.";

/**
 * Follows `press` as a tile drag. Resolves to the drag's handle, or null with the flag off. A
 * press that never moves past the threshold is a click and does nothing.
 */
export async function startTileDrag(press: TileDragPress): Promise<TileDragHandle | null> {
  const tilesOn = await tilesEnabled();
  if (!tilesOn) return null;
  current?.cancel();
  const { source } = press;
  // The tree the press is in: the team's own, or the own tree of a workspace a slot area shows.
  const scope = press.scopeId ?? press.teamKey;
  const teamKey = press.teamKey;
  const start = layoutOf(scope);
  const blocked = blockedOf(teamKey, source);
  const outside = source.kind === "outside";
  // A tab from the file area drops in every tree on screen; any other drag, in the team's own.
  const scopes = outside ? dropScopesOf(teamKey) : [scope];
  const starts = new Map(scopes.map((id) => [id, id === scope ? start : layoutOf(id)]));
  // The scope each zone's tile is in.
  const scopeOfTile = new Map<string, string>();
  // A tab only a window holds, not a workspace, goes to no tile.
  const refusal = outside ? sendRefusalOf(source.key) : null;
  // The file area's own tab bar: a tile's file dropped on it becomes a tab there.
  const intoArea = fileAreaKeyOf(teamKey, start, source);
  let areaBar: { rect: DOMRect; tabs: BarTab[] } | null = null;
  // The band that stands for the file area while it is closed.
  let closedBand: AreaBand | null = null;
  // The hidden area's "‹n› tabs" button, while it draws: a tile dropped on it joins the area, which
  // shows again.
  let showButton: DOMRect | null = null;
  // A terminal reorders along its own bar only when its press says how.
  const ownBar =
    source.kind === "tab" || outside || (source.kind === "terminal" && !!press.onReorder);
  const bar = ownBar && press.bar ? barTabs(press.bar) : null;
  const name = press.name ?? nameOfSource(scope, start, source);
  // A terminal's zones are a tab's: it joins a centre and splits off on an edge.
  const drag = source.kind === "tile" ? "tile" : "tab";
  const remoteRefusal =
    press.refusal ??
    (source.kind === "terminal" ? remoteRefusalOf(teamKey, source.cell, name) : null);
  // The pinned edge takes a one-tab tile, while one is in the window.
  const pinnable =
    scope === teamKey &&
    source.kind === "tile" &&
    pinEdgeSlot() !== null &&
    pinKeyOf(teamKey, source.cell) !== null;
  const pinLabel = `Pin ${name} to the right edge`;
  let hint = "";
  let unsubscribe = () => {};
  // The tiles as drawn when the drag starts: any layout change under it cancels it.
  let tiles: ZoneTile[] = [];
  let bars: JoinBar[] = [];

  const showHint = (text: string) => {
    if (text === hint) return;
    hint = text;
    postStatusLine({ key: STATUS_LINE_HINT_KEY, kind: "info", text });
  };

  /** Where `point` drops: a gap in the source's own bar or in a bar it joins, the pinned edge,
   *  else a zone. A tab at the edge over no zone is refused there. */
  const targetAt = (point: DragPoint): DragTarget => {
    if (bar && inside(bar.rect, point))
      return { gap: reorderGap(point.x, bar.tabs), join: null, zone: null, tiles: [], pin: null };
    if (areaBar && inside(areaBar.rect, point))
      return {
        gap: reorderGap(point.x, areaBar.tabs),
        join: null,
        zone: null,
        tiles: [],
        pin: null,
        area: true,
      };
    // Checked before the zones: it holds the top row, where no tile has any, or with no top bar
    // the top of main's right half, over the tiles' top zones there. A hidden area's tabs keep
    // their order: the file joins at the end, as on its "‹n› tabs" button.
    if (closedBand && inside(closedBand.hit, point)) {
      const { tabs, hidden } = useViewerStore.getState().fileArea;
      return {
        gap: hidden ? tabs.length : 0,
        join: null,
        zone: null,
        tiles: [],
        pin: null,
        area: true,
        band: true,
      };
    }
    if (showButton && inside(showButton, point))
      return {
        gap: useViewerStore.getState().fileArea.tabs.length,
        join: null,
        zone: null,
        tiles: [],
        pin: null,
        area: true,
      };
    const join = bars.find((b) => inside(b.rect, point)) ?? null;
    // A terminal opens as the bar's last tab, so its gap is the bar's end.
    if (join) {
      const gap = source.kind === "terminal" ? join.tabs.length : reorderGap(point.x, join.tabs);
      return { gap, join, zone: null, tiles: [], pin: null };
    }
    const edge = pinEdgeZoneAt(point, windowRect(), { drag, tilesOn });
    if (edge === "pin" && pinnable) return { gap: null, join: null, zone: null, tiles, pin: "pin" };
    const zone = remoteRefusal || refusal ? null : resolveZoneAt(point, tiles, { drag });
    // A window with no pinned edge has no edge to refuse a tab at.
    const refused = !zone && edge === "refused" && pinEdgeSlot() !== null;
    return { gap: null, join: null, zone, tiles, pin: refused ? "refused" : null };
  };

  const show = (point: DragPoint) => {
    const { gap, join, zone, tiles, pin, area, band } = targetAt(point);
    document.body.style.cursor = refusal && gap === null ? NOT_ALLOWED_CURSOR : MOVE_CURSOR;
    setTileDragView({
      source,
      name,
      point,
      tiles,
      zone,
      gap:
        gap === null || band
          ? null
          : { cell: area ? FILE_AREA_CELL : (join?.cell ?? source.cell), index: gap },
      pinEdge: pinnable
        ? { rect: pinEdgeBand(windowRect()), live: pin === "pin", label: pinLabel }
        : null,
      areaBand: closedBand
        ? {
            rect: closedBand.rect,
            live: !!band,
            label: closedBand.label,
            landing: band ? closedBand.landing : null,
          }
        : null,
    });
    if (join) showHint(`Join as tab: ${tileNameOf(scope, join.cell)}`);
    else if (area) showHint(`Move ${name} to the file area`);
    else if (gap !== null) showHint(`Move ${name} here`);
    else if (refusal) showHint(refusal);
    else if (pin === "pin") showHint(pinLabel);
    else if (remoteRefusal) showHint(remoteRefusal);
    else if (pin === "refused") showHint(PIN_TILE_ONLY);
    else if (zone) {
      showHint(
        `${zoneLabel(zone)}: ${tileNameOf(scopeOfTile.get(zone.tileId) ?? scope, zone.tileId)}`,
      );
    } else showHint(`Moving ${name}: Esc cancels`);
  };

  const end = () => {
    unsubscribe();
    if (current === handle) current = null;
    if (getTileDragView()?.source === source) setTileDragView(null);
    document.body.style.cursor = "";
    clearStatusLine(STATUS_LINE_HINT_KEY);
    releaseStatusLine();
  };

  const handle = beginTileDrag(
    { x: press.x, y: press.y, pointerId: press.pointerId },
    {
      onStart: (point) => {
        holdStatusLine();
        tiles = [];
        for (const [id, layout] of starts) {
          if (refusal) break;
          const own = dragZoneTiles(layout, source, tileRects(layout), { blocked });
          for (const tile of own) scopeOfTile.set(tile.id, id);
          tiles.push(...own);
        }
        bars = refusal || remoteRefusal ? [] : joinBars(teamKey, starts, source);
        const shownBar = intoArea ? fileAreaBar() : null;
        areaBar = shownBar ? barTabs(shownBar) : null;
        showButton = intoArea
          ? (document.querySelector(`[${FILE_AREA_SHOW_ATTR}]`)?.getBoundingClientRect() ?? null)
          : null;
        closedBand =
          intoArea && !shownBar
            ? closedAreaBand(teamKey, pinEdgeSlot() !== null, showButton !== null)
            : null;
        // Any change to the layout under the drag ends it: what it shows is no longer there. A
        // save that rebuilds the same tree is no change. So does a dragged terminal ending,
        // exiting or hidden.
        const state = stateOfSource(useViewerStore.getState(), source);
        const offViewer = useViewerStore.subscribe((s) => {
          const moved = [...starts].some(
            ([id, layout]) => !sameTree(selectScopeTileRoot(s, id), layout.tree),
          );
          // The tab dragged out of the file area must still be one of its tabs.
          if (moved || (outside && !s.fileArea.tabs.includes(source.key))) handle.cancel();
          else if (stateOfSource(s, source) !== state) handle.cancel();
        });
        const offCells = useTileCellTabs.subscribe((s) => {
          if (cellsOfTeam(s.byTeam, teamKey) !== start.cells) handle.cancel();
        });
        unsubscribe = () => {
          offViewer();
          offCells();
        };
        show(point);
      },
      onMove: show,
      onDrop: (point) => {
        const { gap, join, zone, pin, area } = targetAt(point);
        end();
        // A drop that can land nowhere says why, as the hint did while it hovered.
        if (!join && gap === null && !zone && !refusal && pin !== "pin") {
          // A refused terminal's hint was shown the while it hovered.
          if (remoteRefusal) return;
          if (pin === "refused") postStatusLine({ kind: "info", text: PIN_TILE_ONLY });
          else postStatusLine({ kind: "info", text: NOWHERE_TO_DROP });
          return;
        }
        if (join && source.kind === "terminal")
          dropTerminal(teamKey, source, join.cell, name, true);
        else if (join && gap !== null) {
          const owner = join.scope;
          joinBar(owner, source, join.cell, barIndex(starts.get(owner) ?? start, join, gap), name);
        } else if (area && gap !== null && intoArea)
          intoFileArea(scope, source, intoArea, gap, name);
        else if (pin === "pin" && source.kind === "tile") void pinTileToEdge(teamKey, source.cell);
        else if (gap !== null && source.kind === "outside" && bar) {
          reorderInFileArea(source.key, bar.tabs, gap);
        } else if (gap !== null && source.kind === "tab" && bar)
          reorder(scope, source, bar.tabs, gap, name);
        else if (gap !== null && source.kind === "terminal" && bar)
          press.onReorder?.(
            bar.tabs.map((t) => t.key),
            gap,
          );
        else if (source.kind === "outside") {
          // A tab no workspace can hold snaps back and says why; any other lands in its zone.
          if (refusal) sayWhySendRefused(source.key);
          else if (zone)
            outOfFileArea(scopeOfTile.get(zone.tileId) ?? scope, teamKey, source, zone, name);
        } else if (zone && source.kind === "terminal") dropTerminal(teamKey, source, zone, name);
        else if (zone) drop(scope, source, zone, name);
      },
      onCancel: end,
    },
  );
  current = handle;
  return handle;
}

/** Ends the live drag, if any, as a cancel: for a tile closed or a team switched under it. */
export function cancelTileDrag(): void {
  current?.cancel();
}

/** Posts what a drop did, with Undo for 10 s: `undo`, by default the layout's last step. */
function announce(teamKey: string, text: string, undo = () => void undoTileLayout(teamKey)): void {
  postStatusLine({ kind: "undo", text, action: { label: "Undo", run: undo } });
}

/** A tab dropped in a gap of its own bar. */
function reorder(
  teamKey: string,
  source: TileDragSource,
  shown: readonly BarTab[],
  gap: number,
  name: string,
) {
  if (source.kind !== "tab") return;
  const layout = layoutOf(teamKey);
  const { keys } = tabsOf(layout.cells, source.cell);
  // The gap is among the tabs the bar draws; a bar folding tabs into +N draws fewer, so the gap
  // after the last drawn tab is right after it, before the folded ones.
  // A workspace's bar also draws its terminals' tabs, which are not the cell's.
  const before = shown.slice(gap).find((t) => keys.includes(t.key))?.key;
  const last = shown.filter((t) => keys.includes(t.key)).at(-1)?.key;
  const at = before ? keys.indexOf(before) : last ? keys.indexOf(last) + 1 : keys.length;
  const to = reorderIndex(keys.indexOf(source.key), at);
  if (to === null) return;
  const cells = moveTab(layout.cells, source.cell, source.key, to);
  if (!commitTileLayout(teamKey, { ...layout, cells }, { gesture: "tile.dragReorder" })) return;
  focusTileCell(teamKey, source.cell);
  const next = tabsOf(cells, source.cell).keys[to + 1];
  announce(
    teamKey,
    next ? `Moved ${name} before ${tileNameOf(teamKey, next)}` : `Moved ${name} to the end`,
  );
}

/** A tab or a tile dropped in a gap of another tile's bar, joining it there; run on the layout as
 *  it is now. */
function joinBar(
  teamKey: string,
  source: TileDragSource,
  cell: string,
  index: number,
  name: string,
) {
  const dropped = dropOnBar(layoutOf(teamKey), source, cell, index);
  // Refused after all (the bar filled while the drag hovered): say so, never nothing.
  if (!dropped) {
    postStatusLine({ kind: "info", text: `${name} can't join ${tileNameOf(teamKey, cell)}` });
    return;
  }
  const { renamed } = dropped;
  if (!commitTileLayout(teamKey, dropped.layout, { gesture: "tile.dragJoin" }, undefined, renamed))
    return;
  // A tab from the file area leaves it; one layout step in the tree, so its undo gives it back.
  if (source.kind === "outside") sendFileAreaTabAway(source.key);
  focusTileCell(teamKey, dropped.cell);
  announce(teamKey, movedText(name, tileNameOf(teamKey, cell), "center"));
}

/** A drag dropped on a zone, run on the layout as it is now. */
function drop(teamKey: string, source: TileDragSource, zone: DragZoneHit, name: string) {
  const layout = layoutOf(teamKey);
  const at: TileDropZone = { tileId: zone.tileId, side: zone.side };
  const dropped = dropAt(layout, source, at);
  if (!dropped || blockedOf(teamKey, source)(at.tileId).includes(at.side)) return;
  // A tile (or a one-tab tile's only tab) moves its leaf and keeps every tab.
  const asTile = dropped.layout.cells === layout.cells;
  const { cause, gesture } = opOf(source, at, asTile);
  if (!commitTileLayout(teamKey, dropped.layout, cause, gesture, dropped.renamed)) return;
  focusTileCell(teamKey, dropped.cell);
  const target = tileNameOf(teamKey, droppedBeside(dropped, at.tileId));
  announce(teamKey, movedText(name, target, at.side));
}

/** A terminal from a workspace's panes, dropped on a zone: it moves through the one open of a
 *  terminal into a tile, the same session, and that move, once shown, is the drop's one undo
 *  step. */
function dropTerminal(
  teamKey: string,
  source: Extract<TileDragSource, { kind: "terminal" }>,
  zone: DragZoneHit | string,
  name: string,
  onBar = false,
) {
  const before = layoutOf(teamKey);
  // A drop on a workspace tile's bar joins it, which its centre zone refuses.
  const at: TileDropZone =
    typeof zone === "string"
      ? { tileId: zone, side: "center" }
      : { tileId: zone.tileId, side: zone.side };
  const ref = tileRefOfKey(source.key);
  if (
    !ref ||
    !dropAt(before, source, at) ||
    (!onBar && blockedOf(teamKey, source)(at.tileId).includes(at.side))
  )
    return;
  const target: TileTarget =
    at.side === "center" ? { cell: at.tileId } : { beside: at.tileId, ...EDGE_SPLIT[at.side] };
  const rows = useInboxSessionsStore.getState().sessions;
  const opened = openTerminalInTile(teamKey, ref, target, rows);
  if (opened.status === "refused") {
    postStatusLine({ kind: "info", text: opened.reason });
    return;
  }
  if (opened.status === "focused") {
    focusTileCell(teamKey, opened.cell);
    return;
  }
  const session = sessionOfKey(source.key);
  const cell = at.side === "center" ? at.tileId : null;
  onceTerminalShown(teamKey, opened.key, cell, (shown) => {
    if (!shown || !recordTileLayoutChange(teamKey, before)) return;
    focusTileCell(teamKey, cell ?? opened.key);
    // The layout goes back first; the terminal, out of every tile then, goes to its tray.
    announce(teamKey, movedText(name, tileNameOf(teamKey, at.tileId), at.side), () => {
      if (undoTileLayout(teamKey) && session) void returnToTray({ teamKey, tabId: session });
    });
  });
}

/** A tab dropped in a gap of the file area's own strip: it takes that place among the tabs, the
 *  gap read among the tabs the strip draws, so one folded into +N keeps its place. */
function reorderInFileArea(key: string, shown: readonly BarTab[], gap: number) {
  const { tabs } = useViewerStore.getState().fileArea;
  const before = shown.slice(gap).find((t) => tabs.includes(t.key))?.key;
  const last = shown.filter((t) => tabs.includes(t.key)).at(-1)?.key;
  const at = before ? tabs.indexOf(before) : last ? tabs.indexOf(last) + 1 : tabs.length;
  const to = reorderIndex(tabs.indexOf(key), at);
  if (to !== null) reorderFileAreaTab(key, to);
}

/** A tab of the file area dropped on a tile's zone of `owner`'s tree: the file moves there, joining
 *  that tile or in a tile of its own, and leaves the area. One layout step in that tree, so its
 *  undo gives the file back to the area. */
function outOfFileArea(
  owner: string,
  teamKey: string,
  source: Extract<TileDragSource, { kind: "outside" }>,
  zone: DragZoneHit,
  name: string,
) {
  const layout = layoutOf(owner);
  const at: TileDropZone = { tileId: zone.tileId, side: zone.side };
  const dropped = dropAt(layout, source, at);
  if (!dropped || blockedOf(teamKey, source)(at.tileId).includes(at.side)) return;
  const cause: LayoutCause = {
    gesture: at.side === "center" ? "tile.dragJoin" : "tile.dragSplit",
  };
  if (!commitTileLayout(owner, dropped.layout, cause, undefined, dropped.renamed)) return;
  sendFileAreaTabAway(source.key);
  focusTileCell(owner, dropped.cell);
  const target = tileNameOf(owner, droppedBeside(dropped, at.tileId));
  announce(owner, movedText(name, target, at.side), () => void undoTileLayout(owner));
}

/** A file's tab, or its tile of one tab, dropped on the file area's strip at `gap`: it leaves its
 *  tile and becomes the area's tab there, which opens the area. One layout step in the tile's
 *  tree, so its undo puts the file back. */
function intoFileArea(
  teamKey: string,
  source: TileDragSource,
  key: string,
  gap: number,
  name: string,
) {
  if (source.kind !== "tab" && source.kind !== "tile") return;
  moveTabIntoFileArea(teamKey, source.cell, key, gap, name);
}

/** The tab `key` of tile `cell` in `teamKey`'s tree moves to the file area at `gap`, as a drop on
 *  its strip or its closed band does, and as a tab's Move to file area does (the end of the strip
 *  by default). */
export function moveTabIntoFileArea(
  teamKey: string,
  cell: string,
  key: string,
  gap?: number,
  name: string = tileNameOf(teamKey, key),
) {
  const taken = takeTab(layoutOf(teamKey), cell, key);
  if (
    !taken ||
    !commitTileLayout(teamKey, taken.rest, { gesture: "tile.moveTo" }, undefined, taken.renamed)
  )
    return;
  takeTabIntoFileArea(key, gap);
  announce(teamKey, `Moved ${name} to the file area`);
}

/** The gesture a drop is, and the one kit op it is when it is one. */
function opOf(
  source: TileDragSource,
  { tileId, side }: TileDropZone,
  asTile: boolean,
): { cause: LayoutCause; gesture?: KitOp } {
  if (side === "center") return { cause: { gesture: "tile.dragJoin" } };
  if (!asTile) return { cause: { gesture: "tile.dragSplit" } };
  return {
    cause: { gesture: "tile.dragReorder" },
    gesture: {
      op: "move",
      leafId: source.cell,
      target: { targetWorkspaceId: tileId, ...EDGE_SPLIT[side] },
    },
  };
}
