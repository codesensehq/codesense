// SPDX-License-Identifier: MIT
/**
 * `dev:mock` only: `?harness=tile-host&run=<id>` mounts the tile host alone, each tile's body a
 * live pane (`HtmlViewer`) of the probe dashboard, so the tile specs can drive the kit's gestures
 * and watch whether a frame stayed put. The tree is held in a slice the page writes, as a group
 * file re-seed or another writer's rev would.
 *
 * Each tile key's pane is `<run>-<key, dashed>.html` in `/mock-ctx/default/panes`; the spec
 * writes it first. `window.__tileHost` drives the page (see `api`).
 *
 * Each body sits in its tile's size provider and shows its class (`data-size`). With `&bars=1`
 * each also sits in its tab frame, every key a file tab; `floor` turns the 250 px width floor on,
 * folding this harness's nav first.
 *
 * The right bar sits at the right, as in the app: `pin` adds a key to its rail, and a pin shows
 * in the docked bar beside the tiles (`openPin`, or a click on the pin), which narrows them, until
 * the bar closes (`closePin`). Bodies are drawn in one layer at the row, as the workbench draws
 * them, so a pin's body keeps its element between a tile and the bar.
 *
 * `openStory` opens a story's workspace through the app's own open (`openStoryWorkspace`), its
 * workspace a leaf the spec names and its tiles laid out in the shown tree.
 *
 * `switchGroup` switches named groups through the store's own switch (`switchGroup`), on a team
 * of its own: the tree that shows is the layout of the view the store then shows.
 */
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { HtmlViewer } from "@/features/dashboard/components/html-viewer";
import { PinStrip } from "@/features/shell/components/pinned-edge";
import { setBarOpen, showPin, usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { BAR_RAIL_PX } from "@/features/shell/lib/right-bar-dock";
import { BAR_DEFAULT_RATIO, barWidth } from "@/features/shell/lib/right-bar-width";
import type { TileTab } from "@/features/viewer/components/tile-tab-bar";
import {
  CellRailFace,
  CellRailName,
  TileTabFrame,
  TileTabsContext,
  type TileTabsView,
} from "@/features/viewer/components/tile-tab-frame";
import { openStoryWorkspace } from "@/features/viewer/lib/story-workspace";
import { menuDropOf, type MoveTarget, type MoveWhat } from "@/features/viewer/lib/tile-menu-drop";
import {
  appendLeaf,
  dropAt,
  evenSizes,
  leafWorkspaceIds,
  moveLeaf,
  parseMosaicNode,
  pruneLeaf,
  serializeMosaicNode,
  setNodeSizes,
  splitAt,
  swapLeaves,
  type Axis,
  type MosaicNode,
  type SplitSide,
  type TileDragSource,
} from "@/shared/tiling";
import {
  TileHost,
  type CellTabs,
  type TileBodyContext,
  type TileWidthFloor,
} from "@/shared/tiling/tile-host";
import { registerKeepPredicate } from "@/shared/tiling/tile-keep-alive";
import {
  recordLayoutChange,
  redoLayoutChange,
  undoLayoutChange,
  type LayoutSnapshot,
} from "@/shared/tiling/layout-undo";
import { restoreLayout } from "@/shared/tiling/layout-restore";
import { closeKey } from "@/shared/tiling/tile-keys";
import { moveTab, tabsOf } from "@/shared/tiling/tile-tabs";
import { tileViewZoomOf, type TileViewMode } from "@/shared/tiling/tile-view-zoom";
import type { TileDropSide } from "@/shared/tiling/zones";
import { TileSizeProvider, useTileSizeClass } from "@/shared/tiling/use-tile-size-class";
import {
  activeRailKey,
  defaultForegroundLayout,
  useViewerStore,
} from "@/shared/stores/viewer-store";

const PANES_DIR = "/mock-ctx/default/panes";
const CONTENT = "/mock-ctx/default/content";
const params = new URLSearchParams(window.location.search);
const run = params.get("run") ?? "tiles";
const bars = params.get("bars") === "1";
/** The harness nav's width (`w-48`). */
const NAV_PX = 192;

/** The probe pane a tile key's body shows. The spec names it the same way. */
const paneOf = (key: string) => `${run}-${key.replace(/[^a-z0-9]+/gi, "-")}`;

interface HarnessState {
  root: MosaicNode | null;
  zoomPath: number[] | null;
  /** The depth of the first split that zooms: 0 for Expand, deeper for full width or height. */
  zoomFrom: number;
  tabs: ReadonlyMap<string, CellTabs>;
  width: number;
  nav: boolean;
  cap: number | undefined;
  held: ReadonlySet<string>;
  modal: boolean;
  dragLayer: boolean;
  floor: boolean;
  /** The floor collapsed the nav, and has not given it back. */
  navFolded: boolean;
  /** The bar opens over the right of the tiles, as a window too narrow to dock it does. */
  over: boolean;
}

let state: HarnessState = {
  root: null,
  zoomPath: null,
  zoomFrom: 0,
  tabs: new Map(),
  width: 1000,
  nav: true,
  cap: undefined,
  held: new Set(),
  modal: false,
  dragLayer: false,
  floor: false,
  navFolded: false,
  over: false,
};
const listeners = new Set<() => void>();
const set = (patch: Partial<HarnessState>) => {
  state = { ...state, ...patch };
  listeners.forEach((changed) => changed());
};
const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => listeners.delete(changed);
};
const tree = () => {
  if (!state.root) throw new Error("seed the harness first");
  return state.root;
};

/** The harness's layout as the undo stack keeps it, under one key. */
const snapshotOf = (): LayoutSnapshot => {
  const tabs: Record<string, readonly string[]> = {};
  for (const leaf of leafWorkspaceIds(state.root)) tabs[leaf] = tabsOf(state.tabs, leaf).keys;
  return { key: "harness", tree: state.root, tabs };
};
/** Runs `change` as one step ⌥⌘Z undoes, as the app's commit records it. */
const recorded = (change: () => void) => {
  const before = snapshotOf();
  change();
  recordLayoutChange(before, snapshotOf(), { kind: "person" });
};
/** ⌥⌘Z (or ⌥⇧⌘Z with `redo`): the last step walks back through `restoreLayout`, as the app's. */
const undoStep = (redo: boolean) => {
  const to = (redo ? redoLayoutChange : undoLayoutChange)(snapshotOf());
  if (!to) throw new Error(`nothing to ${redo ? "redo" : "undo"}`);
  const back = restoreLayout(to, { tree: state.root, cells: state.tabs });
  set({ root: back.tree, tabs: back.cells });
};

/** The team the harness's group switches run on. */
const GROUP_TEAM = "harness:groups";

const kept = new Set<string>();
registerKeepPredicate((key) => kept.has(key));

/** What a spec drives. Every gesture goes through the kit's own ops. */
const api = {
  /** Replace the shown tree, as a group file's head does: new objects every time. */
  seed: (saved: unknown) => set({ root: parseMosaicNode(saved) }),
  /** The shown tree, serialized. */
  tree: () => serializeMosaicNode(state.root),
  /** The same keys, every node new: a launch hydrate or a conflict reload. */
  reseed: () => set({ root: parseMosaicNode(serializeMosaicNode(tree())) }),
  split: (target: string, axis: Axis, side: SplitSide, key: string) =>
    set({ root: splitAt(tree(), target, axis, side, key) }),
  close: (key: string) => set({ root: pruneLeaf(tree(), key) }),
  move: (key: string, target: string, axis: Axis, side: SplitSide) =>
    set({ root: moveLeaf(tree(), key, { targetWorkspaceId: target, axis, side }) }),
  append: (key: string) => set({ root: appendLeaf(state.root, key) }),
  /** Another writer's rev: the head re-read with one more leaf, written to the slice. */
  grow: (key: string) =>
    set({ root: parseMosaicNode(serializeMosaicNode(appendLeaf(state.root, key))) }),
  sizes: (path: number[], sizes: number[]) => set({ root: setNodeSizes(tree(), path, sizes) }),
  /** Opens story `storyId`, its workspace the leaf `workspaceId` and no lead; what it laid out. */
  openStory: async (storyId: string, workspaceId: string) => {
    const opened = await openStoryWorkspace(storyId, {
      resolveTeam: async () => ({ org: "acme", team: "core" }),
      ensureOpen: async () => workspaceId,
      tree: () => state.root,
      saved: async () => null,
      sessions: () => [],
      commit: (_teamKey, next) => set({ root: next }),
    });
    return opened?.laidOut ?? null;
  },
  /** Shows named group rail `railKey` (null: the view the first switch left) in one store write,
   *  `seed` its tiles the first time; the tree that shows becomes that view's. */
  switchGroup: (railKey: string | null, seed?: unknown) => {
    const store = useViewerStore.getState();
    // The tree that shows is the layout of the view that shows, wherever the spec put it.
    const shown = defaultForegroundLayout({ preset: "custom", root: tree() });
    const from = activeRailKey(store, GROUP_TEAM);
    useViewerStore.setState((s) =>
      from === null
        ? { foregroundLayout: { ...s.foregroundLayout, [GROUP_TEAM]: shown } }
        : {
            foregroundLayoutByRail: {
              ...s.foregroundLayoutByRail,
              [GROUP_TEAM]: { ...s.foregroundLayoutByRail[GROUP_TEAM], [from]: shown },
            },
          },
    );
    const layout = seed
      ? defaultForegroundLayout({ preset: "custom", root: parseMosaicNode(seed) })
      : undefined;
    store.switchGroup(GROUP_TEAM, railKey, layout);
    const now = useViewerStore.getState();
    const to = activeRailKey(now, GROUP_TEAM);
    const next =
      to === null ? now.foregroundLayout[GROUP_TEAM] : now.foregroundLayoutByRail[GROUP_TEAM]?.[to];
    set({ root: next?.root ?? null });
  },
  zoom: (path: number[] | null) => set({ zoomPath: path, zoomFrom: 0 }),
  /** Full width or full height for `cell`, as ⌃⇧⌘+arrow shows it (`tileViewZoomOf`); null
   *  restores. */
  view: (cell: string | null, mode: TileViewMode = "width") => {
    const zoom = cell === null ? null : tileViewZoomOf(tree(), cell, mode);
    if (cell !== null && !zoom) throw new Error(`${cell} has nothing to hide by ${mode}`);
    set({ zoomPath: zoom?.path ?? null, zoomFrom: zoom?.from ?? 0 });
  },
  /** Close tile and ⌥⇧⌘W: every tab of `cell` closes as ⌘W closes one (`closeKey`), and the tile
   *  beside takes its space. */
  closeTile: (cell: string) =>
    recorded(() => {
      let layout = { tree: tree() as MosaicNode | null, cells: state.tabs };
      for (const key of tabsOf(state.tabs, cell).keys) {
        const at = [...layout.cells].find(([, tabs]) => tabs.keys.includes(key))?.[0] ?? cell;
        const closed = closeKey(layout, at, key);
        if (!closed) throw new Error(`the close of ${key} in ${at} closed nothing`);
        layout = closed.layout;
      }
      set({ root: layout.tree, tabs: layout.cells });
    }),
  /** ⌥⌘Z and ⌥⇧⌘Z over the steps `recorded` kept. */
  undo: () => undoStep(false),
  redo: () => undoStep(true),
  /** A tab or a tile dropped on a tile's zone, through the drag's own op (`dropAt`). */
  drop: (source: TileDragSource, tileId: string, side: TileDropSide) => {
    const dropped = dropAt({ tree: tree(), cells: state.tabs }, source, { tileId, side });
    if (!dropped) throw new Error(`the drop of ${source.cell} on ${tileId} moved nothing`);
    set({ root: dropped.layout.tree, tabs: dropped.layout.cells });
  },
  /** A menu's move of `what` out of `cell` to `to`, through the op the menus commit
   *  (`menuDropOf`): a tab's Split Right, Split Down or Move to ▸, or a whole tile's Move to ▸.
   *  The harness has no workspace leaves. */
  menuMove: (cell: string, what: MoveWhat, to: MoveTarget) => {
    const moved = menuDropOf({ tree: tree(), cells: state.tabs }, new Set(), cell, what, to);
    if (!moved) throw new Error(`the menu move out of ${cell} to ${to.tileId} moved nothing`);
    set({ root: moved.layout.tree, tabs: moved.layout.cells });
  },
  /** Swap with ▸ and ⌃⌥⌘+arrow: tiles `a` and `b` trade places, through `swapLeaves`. */
  swap: (a: string, b: string) => {
    const root = swapLeaves(tree(), a, b);
    if (root === state.root) throw new Error(`the swap of ${a} and ${b} moved nothing`);
    set({ root });
  },
  /** Even out sizes and ⌥⌘=: every split's sizes even, through `evenSizes`. */
  evenOut: () => set({ root: evenSizes(tree()) }),
  /** A tab dragged along its bar to `index`, as the drag's reorder does (`moveTab`). */
  reorder: (cell: string, key: string, index: number) => {
    const tabs = moveTab(state.tabs, cell, key, index);
    if (tabs === state.tabs) throw new Error(`${key} is already at ${index} in ${cell}`);
    set({ tabs });
  },
  tabs: (cell: string, keys: string[], active: string) =>
    set({ tabs: new Map([...state.tabs, [cell, { keys, active }]]) }),
  width: (px: number) => set({ width: px }),
  nav: (open: boolean) => set({ nav: open, navFolded: false }),
  floor: (on: boolean) => set({ floor: on }),
  over: (on: boolean) => set({ over: on }),
  cap: (n: number | undefined) => set({ cap: n }),
  keep: (key: string) => void kept.add(key),
  hold: (key: string) => set({ held: new Set([...state.held, key]) }),
  release: (key: string) => set({ held: new Set([...state.held].filter((k) => k !== key)) }),
  modal: (open: boolean) => set({ modal: open }),
  dragLayer: (open: boolean) => set({ dragLayer: open }),
  /** Pins `key` on the edge, as `pinTile` does once the write is kept. */
  pin: (key: string) => usePinnedEdge.setState((s) => ({ pins: [...s.pins, key] })),
  /** Shows a pin in the docked bar, as a click on the pin or ⌘J does. */
  openPin: (key: string) => showPin(key),
  closePin: () => setBarOpen(false),
};
Object.assign(window, { __tileHost: api });

/** A tile's body: the probe pane, its instance id fixed for the body's life. */
function ProbeBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const [instance] = useState(() => crypto.randomUUID());
  const held = useSyncExternalStore(subscribe, () => state.held.has(tileKey));
  const { reportLoading } = context;
  const loaded = useCallback(() => reportLoading(false), [reportLoading]);
  const loading = useCallback(() => reportLoading(true), [reportLoading]);
  useLayoutEffect(loading, [loading]);
  const fileName = `${paneOf(tileKey)}.html`;
  const size = useTileSizeClass();
  return (
    <div
      data-instance={instance}
      data-size={size.xs ? (size.short ? "xs short" : "xs") : size.short ? "short" : "full"}
      className="h-full w-full"
    >
      {!held && (
        <HtmlViewer
          filePath={`${PANES_DIR}/${fileName}`}
          teamContentPath={CONTENT}
          refreshKey={0}
          visible={context.visible}
          onPageStart={loading}
          onPageLoad={loaded}
          pane={{ contentRoot: CONTENT, panesDir: PANES_DIR, fileName, badge: "live" }}
        />
      )}
    </div>
  );
}
const renderBody = (key: string, context: TileBodyContext) => (
  <ProbeBody tileKey={key} context={context} />
);
const renderSkeleton = () => <div data-tile-skeleton="pane" className="h-full w-full bg-muted" />;

const tabOf = (key: string): TileTab => ({ key, kind: "file", name: `docs/plans/${key}.md` });
const renderRail = (cell: string) => <CellRailFace cell={cell} />;
const renderRailName = (cell: string) => <CellRailName cell={cell} />;

function HarnessFrame({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  return (
    <TileSizeProvider tileKey={tileKey}>
      {bars ? <TileTabFrame tileKey={tileKey}>{children}</TileTabFrame> : children}
    </TileSizeProvider>
  );
}

/** The floor over this harness's nav: the host sits beside it, so a nav the floor folded is
 *  given back from the host's width. */
function useHarnessFloor(s: HarnessState): TileWidthFloor | undefined {
  const navGives = s.nav || s.navFolded ? NAV_PX : 0;
  const folded = s.navFolded;
  return useMemo(
    () =>
      s.floor
        ? {
            space: (width) => ({ width: width - (folded ? NAV_PX : 0), navWidth: navGives }),
            onNavFold: (collapse) => {
              if (collapse && state.nav) set({ nav: false, navFolded: true });
              else if (!collapse && state.navFolded) set({ nav: true, navFolded: false });
            },
            renderRail,
            renderRailName,
          }
        : undefined,
    [s.floor, folded, navGives],
  );
}

const NONE_PLACED: ReadonlySet<string> = new Set();

export function TileHostHarness() {
  const s = useSyncExternalStore(subscribe, () => state);
  const widthFloor = useHarnessFloor(s);
  const pinKeys = usePinnedEdge((p) => p.pins);
  const pins = useMemo(() => new Set(pinKeys), [pinKeys]);
  const selected = usePinnedEdge((p) => p.open);
  const barOpen = useViewerStore((v) => v.rightPaneOpen);
  const paneKey = barOpen ? selected : null;
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const tabsView = useMemo<TileTabsView>(
    () => ({
      cells: s.tabs,
      describe: tabOf,
      onSelect: (cell, key) => api.tabs(cell, [...(s.tabs.get(cell)?.keys ?? [cell])], key),
      onClose: () => {},
    }),
    [s.tabs],
  );
  return (
    <TooltipProvider>
      <main className="relative flex h-screen" style={{ width: s.width }}>
        {s.nav && <nav data-testid="harness-nav" className="w-48 shrink-0" />}
        <section className="min-w-0 flex-1">
          <TileTabsContext.Provider value={tabsView}>
            <TileHost
              node={s.root}
              renderBody={renderBody}
              renderSkeleton={renderSkeleton}
              wrapBody={HarnessFrame}
              onSizesCommit={api.sizes}
              zoomPath={s.zoomPath}
              zoomFrom={s.zoomFrom}
              cellTabs={s.tabs}
              keepAliveCap={s.cap}
              widthFloor={widthFloor}
              pins={pins}
              paneKey={paneKey}
              paneSlot={paneKey === null ? null : slot}
              paneOver={s.over}
              bodyLayer={layer}
            />
          </TileTabsContext.Provider>
        </section>
        {paneKey !== null && (
          <div
            ref={setSlot}
            data-testid="right-bar"
            className={s.over ? "pointer-events-none absolute inset-y-0 right-0" : "shrink-0"}
            style={
              s.over
                ? { width: `${barWidth(BAR_DEFAULT_RATIO, s.width - BAR_RAIL_PX).px}px` }
                : { flex: `0 0 ${barWidth(BAR_DEFAULT_RATIO, s.width - BAR_RAIL_PX).px}px` }
            }
          />
        )}
        {pinKeys.length > 0 && <PinStrip placed={NONE_PLACED} onFocusPlaced={() => {}} />}
        <div
          ref={setLayer}
          data-tile-body-layer=""
          className="pointer-events-none absolute inset-0 z-0"
        />
        <Dialog open={s.modal} onOpenChange={(open) => api.modal(open)}>
          <DialogContent data-testid="harness-modal">
            <DialogTitle>Modal</DialogTitle>
            <button type="button" data-testid="harness-modal-button">
              Modal button
            </button>
          </DialogContent>
        </Dialog>
        {s.dragLayer &&
          createPortal(
            <div data-testid="harness-drag-layer" className="fixed inset-0 z-50 cursor-grabbing" />,
            document.body,
          )}
      </main>
    </TooltipProvider>
  );
}
