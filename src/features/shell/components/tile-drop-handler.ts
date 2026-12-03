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
  recordTileLayoutChange,
  tileLayoutOf as layoutOf,
  tileNameOf,
  undoTileLayout,
  workspaceLeavesOf,
} from "@/features/viewer/lib/tile-key-actions";
import { pinKeyOf, pinTileToEdge } from "@/features/viewer/lib/tile-menu-moves";
import { droppedBeside, movedText } from "@/features/viewer/lib/tile-move-hint";
import { onceTerminalShown } from "@/features/viewer/lib/tile-shown-wait";
import {
  openTerminalInTile,
  returnToTray,
  type TileTarget,
} from "@/features/viewer/lib/tile-terminals";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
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
  selectForegroundTileRoot,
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
import type { TileLayout } from "@/shared/tiling/tile-keys";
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

/** A press that may become a tile drag. */
export interface TileDragPress {
  teamKey: string;
  source: TileDragSource;
  pointerId: number;
  x: number;
  y: number;
  /** The tab bar pressed in: a tab moved along it reorders. */
  bar: HTMLElement | null;
  /** What the drag holds, by name, when its key alone doesn't say (a terminal's tab name). */
  name?: string;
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

/** A workspace leaf's tabs are the workspace's own: a tab or a terminal joins no workspace. */
function blockedOf(teamKey: string, source: TileDragSource) {
  const workspaces = workspaceLeavesOf(teamKey);
  return (tileId: string): readonly TileDropSide[] =>
    source.kind !== "tile" && workspaces.has(tileId) ? ["center"] : [];
}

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
  cell: string;
  rect: DOMRect;
  tabs: BarTab[];
}

/** The workspace tiles' bars `source` can join as drawn: none for a terminal or a workspace. */
function joinBars(teamKey: string, layout: TileLayout, source: TileDragSource): JoinBar[] {
  const workspaces = workspaceLeavesOf(teamKey);
  if (source.kind === "terminal" || workspaces.has(source.cell)) return [];
  const bars: JoinBar[] = [];
  for (const cell of leafWorkspaceIds(layout.tree)) {
    if (cell === source.cell || !workspaces.has(cell)) continue;
    const frame = queryShown(
      `[data-tile-body][data-tile-shown="true"] [data-tile-frame="${CSS.escape(cell)}"]`,
    );
    const bar = frame?.querySelector<HTMLElement>(":scope > [data-testid='tile-tab-bar']");
    if (bar) bars.push({ cell, ...barTabs(bar) });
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
}

/**
 * Follows `press` as a tile drag. Resolves to the drag's handle, or null with the flag off. A
 * press that never moves past the threshold is a click and does nothing.
 */
export async function startTileDrag(press: TileDragPress): Promise<TileDragHandle | null> {
  const tilesOn = await tilesEnabled();
  if (!tilesOn) return null;
  current?.cancel();
  const { teamKey, source } = press;
  const start = layoutOf(teamKey);
  const blocked = blockedOf(teamKey, source);
  const bar = source.kind === "tab" && press.bar ? barTabs(press.bar) : null;
  const name = press.name ?? nameOfSource(teamKey, start, source);
  // A terminal's zones are a tab's: it joins a centre and splits off on an edge.
  const drag = source.kind === "tile" ? "tile" : "tab";
  const remoteRefusal =
    source.kind === "terminal" ? remoteRefusalOf(teamKey, source.cell, name) : null;
  // The pinned edge takes a one-tab tile, while one is in the window.
  const pinnable =
    source.kind === "tile" && pinEdgeSlot() !== null && pinKeyOf(teamKey, source.cell) !== null;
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
    if (bar && source.kind === "tab" && inside(bar.rect, point))
      return { gap: reorderGap(point.x, bar.tabs), join: null, zone: null, tiles: [], pin: null };
    const join = bars.find((b) => inside(b.rect, point)) ?? null;
    if (join)
      return { gap: reorderGap(point.x, join.tabs), join, zone: null, tiles: [], pin: null };
    const edge = pinEdgeZoneAt(point, windowRect(), { drag, tilesOn });
    if (edge === "pin" && pinnable) return { gap: null, join: null, zone: null, tiles, pin: "pin" };
    const zone = remoteRefusal ? null : resolveZoneAt(point, tiles, { drag });
    // A window with no pinned edge has no edge to refuse a tab at.
    const refused = !zone && edge === "refused" && pinEdgeSlot() !== null;
    return { gap: null, join: null, zone, tiles, pin: refused ? "refused" : null };
  };

  const show = (point: DragPoint) => {
    const { gap, join, zone, tiles, pin } = targetAt(point);
    setTileDragView({
      source,
      name,
      point,
      tiles,
      zone,
      gap: gap === null ? null : { cell: join?.cell ?? source.cell, index: gap },
      pinEdge: pinnable
        ? { rect: pinEdgeBand(windowRect()), live: pin === "pin", label: pinLabel }
        : null,
    });
    if (join) showHint(`Join as tab: ${tileNameOf(teamKey, join.cell)}`);
    else if (gap !== null) showHint(`Move ${name} here`);
    else if (pin === "pin") showHint(pinLabel);
    else if (remoteRefusal) showHint(remoteRefusal);
    else if (pin === "refused") showHint(PIN_TILE_ONLY);
    else if (zone) showHint(`${zoneLabel(zone)}: ${tileNameOf(teamKey, zone.tileId)}`);
    else showHint(`Moving ${name}: Esc cancels`);
  };

  const end = () => {
    unsubscribe();
    if (current === handle) current = null;
    if (getTileDragView()?.source === source) setTileDragView(null);
    clearStatusLine(STATUS_LINE_HINT_KEY);
    releaseStatusLine();
  };

  const handle = beginTileDrag(
    { x: press.x, y: press.y, pointerId: press.pointerId },
    {
      onStart: (point) => {
        holdStatusLine();
        tiles = dragZoneTiles(start, source, tileRects(start), { blocked });
        bars = joinBars(teamKey, start, source);
        // Any change to the layout under the drag ends it: what it shows is no longer there. A
        // save that rebuilds the same tree is no change. So does a dragged terminal ending,
        // exiting or hidden.
        const state = stateOfSource(useViewerStore.getState(), source);
        const offViewer = useViewerStore.subscribe((s) => {
          if (!sameTree(selectForegroundTileRoot(s, teamKey), start.tree)) handle.cancel();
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
        const { gap, join, zone, pin } = targetAt(point);
        end();
        if (join && gap !== null)
          joinBar(teamKey, source, join.cell, barIndex(start, join, gap), name);
        else if (pin === "pin" && source.kind === "tile") void pinTileToEdge(teamKey, source.cell);
        else if (gap !== null && source.kind === "tab" && bar) reorder(press, bar.tabs, gap, name);
        else if (zone && source.kind === "terminal") dropTerminal(teamKey, source, zone, name);
        else if (zone) drop(teamKey, source, zone, name);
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
function reorder(press: TileDragPress, shown: readonly BarTab[], gap: number, name: string) {
  const { teamKey, source } = press;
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
  if (!dropped) return;
  if (!commitTileLayout(teamKey, dropped.layout, { gesture: "tile.dragJoin" })) return;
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
  if (!commitTileLayout(teamKey, dropped.layout, cause, gesture)) return;
  focusTileCell(teamKey, dropped.cell);
  const target = tileNameOf(teamKey, droppedBeside(dropped, at.tileId));
  announce(
    teamKey,
    at.side === "center" && source.kind !== "tab"
      ? `Swapped ${name} with ${target}`
      : movedText(name, target, at.side),
  );
}

/** A terminal from a workspace's panes, dropped on a zone: it moves through the one open of a
 *  terminal into a tile, the same session, and that move, once shown, is the drop's one undo
 *  step. */
function dropTerminal(
  teamKey: string,
  source: Extract<TileDragSource, { kind: "terminal" }>,
  zone: DragZoneHit,
  name: string,
) {
  const before = layoutOf(teamKey);
  const at: TileDropZone = { tileId: zone.tileId, side: zone.side };
  const ref = tileRefOfKey(source.key);
  if (
    !ref ||
    !dropAt(before, source, at) ||
    blockedOf(teamKey, source)(at.tileId).includes(at.side)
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

/** The gesture a drop is, and the one kit op it is when it is one. */
function opOf(
  source: TileDragSource,
  { tileId, side }: TileDropZone,
  asTile: boolean,
): { cause: LayoutCause; gesture?: KitOp } {
  if (side === "center")
    return source.kind === "tab"
      ? { cause: { gesture: "tile.dragJoin" } }
      : { cause: { gesture: "tile.dragSwap" }, gesture: { op: "swap", a: source.cell, b: tileId } };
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
