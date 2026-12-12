// SPDX-License-Identifier: MIT
/**
 * The tile host: one layer per window that mounts every live tile body once, keyed by its tile
 * key, and positions it over its cell. Cells (MosaicView's leaves) only report where they are;
 * a move, swap, split, close, re-tab, Expand or re-seed of the tree moves a body by style and
 * never reparents it, so no frame reloads and no terminal restarts.
 *
 * The host is kind-agnostic, like the kit: it is handed `renderBody(key)` and knows nothing of
 * what fills a tile, which team it belongs to or which window owns it. A body whose key leaves
 * the tree stays mounted hidden until the keep-alive policy (`tile-keep-alive.ts`) lets it go.
 *
 * - Rects: one `ResizeObserver` over the cells and the root, plus a re-measure on each new tree
 *   (a swap or a close moves a cell without resizing it). They live outside React and reach
 *   bodies through `useTileHost()`; a body's wrapper writes its own position to `style`.
 * - Hidden bodies take no pointer input and are not painted. The layer is its own stacking
 *   context, so menus, modals, popovers and the drag layer, which portal above it, sit above
 *   every frame.
 * - The owner gate says whether this window mounts a body; a body it doesn't own draws its
 *   skeleton and leaves a surface slot. Pins mount whatever the gate says.
 */
import {
  Activity,
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";

import type { Axis, MosaicNode } from "./mosaic-tree";
import { MosaicView } from "./mosaic-view";
import type { SizesCommitCause, TileDividerOptions } from "./tile-group";
import { NO_ARRANGEMENT, solveWidths, type TileArrangement, type TileSpace } from "./width-solver";
import {
  evictHidden,
  forgetClosedEvicted,
  markEvicted,
  reportEvictedReload,
  takeEvicted,
} from "./tile-keep-alive";

/** Where a body sits, relative to the host's root. A folded body (its cell measures no area)
 *  keeps its last position and size. */
export interface TileRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** How far the body's bottom edge sits above the layer's foot. */
  foot: number;
  folded: boolean;
}

/** Whether this window mounts a tile's live body. `subscribe` names the keys whose answer may
 *  have changed, so only those are asked again. */
export interface TileOwnerGate {
  owns(key: string): boolean;
  subscribe(changed: (keys: readonly string[]) => void): () => void;
  /** A claim of the key's body is in flight here: the host draws its skeleton, not the surface. */
  claiming?(key: string): boolean;
  /** The key's body turned visible here, or stopped (`isBodyVisible`'s edges; a pin never). */
  visible?(key: string, visible: boolean): void;
}

/** Whether the window is shown: false only while the app hides it (a minimized window is
 *  shown). */
export interface WindowShownSource {
  get(): boolean;
  subscribe(changed: () => void): () => void;
}

/** A cell's tabs: the bodies it holds and the one it shows. */
export interface CellTabs {
  keys: readonly string[];
  active: string;
}

/** What a body is told by its host. */
export interface TileBodyContext {
  /** The body is on screen: in the tree, its cell's active tab and not behind an Expand. */
  visible: boolean;
  /** The body is loading (true) or ready (false). While it loads the host shows the body's
   *  last frame greyed, or its skeleton when it was never ready. */
  reportLoading(loading: boolean): void;
  /** How many times the tile was closed and opened again while its body stayed mounted (the
   *  keep-alive keeps a closed body for an Undo). A body that shows a file reads this to load it
   *  fresh on a reopen, so an edit made while it was closed shows; a hide and show does not count.
   *  Absent means none. */
  opens?: number;
}

/** The host's reads, the same object for the host's whole life. */
export interface TileHostHandle {
  /** Calls `changed` with the key's rect each time it changes. Returns the unsubscribe. */
  subscribeTileRect(key: string, changed: (rect: TileRect) => void): () => void;
  getTileRect(key: string): TileRect | null;
  /** The window is shown and the body is on screen: its cell is in the shown tree and it is the
   *  cell's active tab (a pin placed in the tree too), or it is the pin the pane shows. */
  isBodyVisible(key: string): boolean;
  /** The frames mounted in that body, none for a body not mounted. */
  framesOf(key: string): HTMLIFrameElement[];
  /** The body is mounted, shown or not. */
  hasBody(key: string): boolean;
}

/** The 250 px floor, for a host that draws it: the tiles' space, and the rail's face. */
export interface TileWidthFloor {
  /** The tiles' space at the host's width, with the nav as the person left it: the floor never
   *  folds the nav, it folds tiles to rails. Keep it stable. */
  space(hostWidth: number): TileSpace;
  /** What a folded tile's rail shows: its front tab's icon, and its count. Keep it stable. */
  renderRail(key: string): ReactNode;
  /** A folded tile's name: its rail's tooltip, and "Unfold <name>". Keep it stable. */
  renderRailName?(key: string): ReactNode;
  /** Told each drawn arrangement, and how to unfold a rail, for a view drawn beside the host. */
  onArrangement?(drawn: TileArrangement, unfold: (key: string) => void): void;
  /** That view is drawn and draws the rails, so the host's own are empty spacers. */
  railSpacer?: boolean;
}

/** Test-only: told each time a body renders, and once when it mounts. */
export type TileBodyProbe = (key: string, phase: "render" | "mount") => void;

export interface TileHostProps {
  /** The window's shown tree. Bodies are keyed by leaf id (`tileKey`), never by node object. */
  node: MosaicNode | null;
  /** A tile's live body. Keep it stable: a new function renders every body. */
  renderBody: (key: string, context: TileBodyContext) => ReactNode;
  /** A tile's skeleton in its own kind's form; a plain one by default. Keep it stable. */
  renderSkeleton?: (key: string) => ReactNode;
  /** What goes over the skeleton of a tile another window owns. Keep it stable. */
  renderSurface?: (key: string) => ReactNode;
  /** Mounted once inside each body's wrapper, around the body; `overlay` while the body shows in
   *  the pane rather than in a tile. Keep it stable. */
  wrapBody?: ComponentType<{ tileKey: string; overlay: boolean; children: ReactNode }>;
  /** A divider was released: the split at `path` ([] = root) now has `sizes`. */
  onSizesCommit: (path: number[], sizes: number[], cause: SizesCommitCause) => void;
  /** The index trail to the node an expanded tile fills: the tile itself for Expand, the branch
   *  holding it across its row or down its column for full width or height. */
  zoomPath?: number[] | null;
  /** The depth of the first split on `zoomPath` that zooms; the splits above draw as they are.
   *  0 (Expand) by default. */
  zoomFrom?: number;
  minSizePx?: Record<Axis, number>;
  resizeIdentity?: string;
  /** Each cell's tabs, by leaf id. A cell not here holds one tab, its leaf id. */
  cellTabs?: ReadonlyMap<string, CellTabs>;
  /** The window's pinned tile keys, never evicted and mounted whatever the gate says. */
  pins?: ReadonlySet<string>;
  /** The pin the dedicated pane shows: its body is drawn in `paneSlot`'s place, in place. */
  paneKey?: string | null;
  /** The pane's place, measured as a cell is. The pane shows nothing while it is null. */
  paneSlot?: HTMLElement | null;
  /** The pane is open over the tiles (folded, opened anyway): its body takes focus and a shadow. */
  paneOver?: boolean;
  /** Where the bodies are drawn: one layer for the tiles and the pane, so a body that moves
   *  between them keeps its parent. Rects are measured from it. Default: inside the host. */
  bodyLayer?: HTMLElement | null;
  /** Whether this window mounts each body. Default: every body. Keep it stable. */
  ownerGate?: TileOwnerGate;
  /** Whether the window is shown. Default: always. */
  windowShown?: WindowShownSource;
  /** Hidden bodies kept mounted. Default `tileKeepAliveMaxHidden`. */
  keepAliveCap?: number;
  /** The host's reads, for a caller outside the host. */
  handleRef?: Ref<TileHostHandle>;
  /** Test-only body render counter. */
  renderProbe?: TileBodyProbe;
  /** Draws the width floor: the nav first, then the smallest tile folds to a rail. Without it no
   *  tile folds. */
  widthFloor?: TileWidthFloor;
}

/** The word Loading shows only once a body has loaded this long. */
export const TILE_LOADING_WORD_MS = 400;

const OWN_EVERY_TILE: TileOwnerGate = { owns: () => true, subscribe: () => () => {} };
const ALWAYS_SHOWN: WindowShownSource = { get: () => true, subscribe: () => () => {} };
const NO_PINS: ReadonlySet<string> = new Set();
const NO_TABS: ReadonlyMap<string, CellTabs> = new Map();

const sameRect = (a: TileRect | undefined, b: TileRect) =>
  !!a &&
  a.x === b.x &&
  a.y === b.y &&
  a.width === b.width &&
  a.height === b.height &&
  a.foot === b.foot &&
  a.folded === b.folded;

/** The host's state outside React: cells, rects, body elements and owner listeners. */
class TileHostStore implements TileHostHandle {
  private root: HTMLElement | null = null;
  private observer: ResizeObserver | null = null;
  private slots = new Map<string, HTMLElement>();
  private rects = new Map<string, TileRect>();
  private rectListeners = new Map<string, Set<(rect: TileRect) => void>>();
  private bodies = new Map<string, HTMLElement>();
  private ownerListeners = new Map<string, Set<() => void>>();
  private widthListeners = new Set<() => void>();
  private measuredListeners = new Set<() => void>();
  /** The root's width at the last measure. */
  width = 0;
  /** The latest render's view of the tree, for the reads. */
  view: { keysOf: (cell: string) => readonly string[]; shown: (key: string) => boolean } = {
    keysOf: () => [],
    shown: () => false,
  };
  paneKey: string | null = null;
  private paneSlot: HTMLElement | null = null;
  private layer: HTMLElement | null = null;
  windowShown: WindowShownSource = ALWAYS_SHOWN;

  /** Takes the committed render's tree view, the pane's pin and window source for the reads. */
  sync(view: TileHostStore["view"], paneKey: string | null, windowShown: WindowShownSource) {
    this.view = view;
    this.paneKey = paneKey;
    this.windowShown = windowShown;
  }

  attachRoot(root: HTMLElement | null) {
    this.observer?.disconnect();
    this.observer = null;
    this.root = root;
    if (!root || typeof ResizeObserver === "undefined") return;
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(root);
    for (const slot of this.slots.values()) this.observer.observe(slot);
    if (this.paneSlot) this.observer.observe(this.paneSlot);
    if (this.layer) this.observer.observe(this.layer);
  }

  registerSlot(cell: string, element: HTMLElement | null) {
    const prev = this.slots.get(cell);
    if (prev && prev !== element) {
      this.observer?.unobserve(prev);
      this.slots.delete(cell);
    }
    if (!element) return;
    this.slots.set(cell, element);
    this.observer?.observe(element);
  }

  /** The pane's place, measured as a cell is. */
  registerPaneSlot(element: HTMLElement | null) {
    if (this.paneSlot === element) return;
    if (this.paneSlot) this.observer?.unobserve(this.paneSlot);
    this.paneSlot = element;
    if (element) this.observer?.observe(element);
  }

  /** The layer the bodies are drawn in, whose origin the rects are measured from. */
  registerLayer(element: HTMLElement | null) {
    if (this.layer === element) return;
    if (this.layer) this.observer?.unobserve(this.layer);
    this.layer = element;
    if (element) this.observer?.observe(element);
  }

  registerBody(key: string, element: HTMLElement | null) {
    if (element) this.bodies.set(key, element);
    else this.bodies.delete(key);
  }

  /** Reads every cell's place and tells each body whose rect changed. */
  measure() {
    if (!this.root) return;
    const box = this.root.getBoundingClientRect();
    if (box.width !== this.width) {
      this.width = box.width;
      this.widthListeners.forEach((changed) => changed());
    }
    // Rects are the layer's: the host's own place in it is added once, here.
    const origin = this.layer?.getBoundingClientRect() ?? box;
    const rectOf = (slot: HTMLElement): TileRect => {
      const box = slot.getBoundingClientRect();
      return {
        x: box.left - origin.left,
        y: box.top - origin.top,
        width: box.width,
        height: box.height,
        foot: origin.height - (box.top - origin.top + box.height),
        folded: box.width === 0 || box.height === 0,
      };
    };
    for (const [cell, slot] of this.slots) {
      const rect = rectOf(slot);
      for (const key of this.view.keysOf(cell)) this.setRect(key, rect);
    }
    if (this.paneKey !== null && this.paneSlot) {
      this.setRect(this.paneKey, rectOf(this.paneSlot));
    }
    this.measuredListeners.forEach((changed) => changed());
  }

  /** Calls `changed` after each measure: the dividers' hit areas follow the tiles on it. */
  subscribeMeasured = (changed: () => void) => {
    this.measuredListeners.add(changed);
    return () => void this.measuredListeners.delete(changed);
  };

  private setRect(key: string, measured: TileRect) {
    const prev = this.rects.get(key);
    const next = measured.folded && prev ? { ...prev, folded: true } : measured;
    if (sameRect(prev, next)) return;
    this.rects.set(key, next);
    this.rectListeners.get(key)?.forEach((changed) => changed(next));
  }

  subscribeTileRect = (key: string, changed: (rect: TileRect) => void) => {
    let set = this.rectListeners.get(key);
    if (!set) this.rectListeners.set(key, (set = new Set()));
    set.add(changed);
    return () => {
      set.delete(changed);
      if (set.size === 0) this.rectListeners.delete(key);
    };
  };

  getTileRect = (key: string) => this.rects.get(key) ?? null;

  isBodyVisible = (key: string) =>
    (key === this.paneKey || this.view.shown(key)) && this.windowShown.get();

  /** The tiles whose visibility the gate hears of (active tabs, no pin), and what it last heard. */
  private claimable: readonly string[] = [];
  private claimGate: TileOwnerGate | null = null;
  private reported = new Set<string>();

  /** Tells `gate` which of `keys` turned visible or stopped since it last heard; a pin is left
   *  out, as it is never moved. */
  reportVisible(keys: readonly string[], gate: TileOwnerGate) {
    this.claimable = keys;
    this.claimGate = gate;
    this.refreshVisible();
  }

  refreshVisible = () => {
    const report = this.claimGate?.visible;
    if (!report) return;
    const now = new Set(this.windowShown.get() ? this.claimable : []);
    for (const key of this.reported) if (!now.has(key)) report(key, false);
    for (const key of now) if (!this.reported.has(key)) report(key, true);
    this.reported = now;
  };

  framesOf = (key: string) => [...(this.bodies.get(key)?.querySelectorAll("iframe") ?? [])];

  hasBody = (key: string) => this.bodies.has(key);

  subscribeWidth(changed: () => void) {
    this.widthListeners.add(changed);
    return () => {
      this.widthListeners.delete(changed);
    };
  }

  subscribeOwner(key: string, changed: () => void) {
    let set = this.ownerListeners.get(key);
    if (!set) this.ownerListeners.set(key, (set = new Set()));
    set.add(changed);
    return () => {
      set.delete(changed);
      if (set.size === 0) this.ownerListeners.delete(key);
    };
  }

  ownersChanged(keys: readonly string[]) {
    for (const key of keys) this.ownerListeners.get(key)?.forEach((changed) => changed());
  }

  forget(key: string) {
    this.rects.delete(key);
  }

  /** The handle: the host's reads, bound. */
  handle(): TileHostHandle {
    return {
      subscribeTileRect: this.subscribeTileRect,
      getTileRect: this.getTileRect,
      isBodyVisible: this.isBodyVisible,
      framesOf: this.framesOf,
      hasBody: this.hasBody,
    };
  }
}

const TileHostContext = createContext<TileHostHandle | null>(null);
const SlotContext = createContext<TileHostStore | null>(null);

/** The key of the tile whose body this is. */
export const TileKeyContext = createContext<string | null>(null);

/** Whether the body this is in is on screen (`TileBodyContext.visible`); true outside a body. */
const TileShownContext = createContext(true);

/** Whether the tile this is drawn in is on screen: in the shown tree, its cell's active tab and
 *  not behind an Expand. Outside a tile body, always. The one answer a body's work gates on. */
export function useTileShown(): boolean {
  return useContext(TileShownContext);
}

/**
 * Draws `children` only while their tile is on screen. A hidden tile's children keep their state
 * and DOM but stop: their effects (intervals, polls, listeners, store subscriptions) are cleaned
 * up and they don't render on store changes. Shown again, their effects run anew, so each reads
 * what it missed at once.
 */
export function TileActivity({ children }: { children: ReactNode }) {
  return <Activity mode={useTileShown() ? "visible" : "hidden"}>{children}</Activity>;
}

/** The host's reads, from inside a body. The value never changes. */
export function useTileHost(): TileHostHandle {
  const value = useContext(TileHostContext);
  if (!value) throw new Error("useTileHost must be called inside a tile body");
  return value;
}

/** A cell: an empty region the host measures. */
const TileCellSlot = memo(function TileCellSlot({ id }: { id: string }) {
  const store = useContext(SlotContext);
  const ref = useCallback(
    (element: HTMLDivElement | null) => store?.registerSlot(id, element),
    [store, id],
  );
  return <div ref={ref} data-tile-cell={id} className="h-full w-full" />;
});

const renderCell = (id: string) => <TileCellSlot id={id} />;

/** The leaves behind an Expand: every leaf beside the trail at the splits that zoom. */
function collapsedLeaves(
  root: MosaicNode | null,
  zoomPath: number[] | null | undefined,
  zoomFrom: number,
) {
  const collapsed = new Set<string>();
  if (!root || !zoomPath?.length) return collapsed;
  const collect = (node: MosaicNode) => {
    if (node.kind === "leaf") collapsed.add(node.id);
    else node.children.forEach(collect);
  };
  let at: MosaicNode = root;
  for (const [depth, i] of zoomPath.entries()) {
    if (at.kind !== "split" || !at.children[i]) return new Set<string>();
    if (depth >= zoomFrom) at.children.forEach((child, j) => j !== i && collect(child));
    at = at.children[i];
  }
  return collapsed;
}

function leavesOf(root: MosaicNode | null): string[] {
  if (!root) return [];
  return root.kind === "leaf" ? [root.id] : root.children.flatMap(leavesOf);
}

/** The tree as the host reads it: each cell's tabs, which bodies show, which are active. */
interface HostView {
  cells: readonly string[];
  keysOf: (cell: string) => readonly string[];
  /** Key → in the tree and its cell's active tab. */
  active: ReadonlySet<string>;
  /** Active and not behind an Expand: on screen. */
  displayed: ReadonlySet<string>;
}

function readView(
  node: MosaicNode | null,
  zoomPath: number[] | null | undefined,
  zoomFrom: number,
  tabs: ReadonlyMap<string, CellTabs>,
): HostView {
  const cells = leavesOf(node);
  const collapsed = collapsedLeaves(node, zoomPath, zoomFrom);
  const active = new Set<string>();
  const displayed = new Set<string>();
  for (const cell of cells) {
    const key = tabs.get(cell)?.active ?? cell;
    active.add(key);
    if (!collapsed.has(cell)) displayed.add(key);
  }
  return { cells, keysOf: (cell) => tabs.get(cell)?.keys ?? [cell], active, displayed };
}

export function TileHost({
  node,
  renderBody,
  renderSkeleton,
  renderSurface,
  wrapBody,
  onSizesCommit,
  zoomPath,
  zoomFrom = 0,
  minSizePx,
  resizeIdentity,
  cellTabs = NO_TABS,
  pins = NO_PINS,
  paneKey = null,
  paneSlot = null,
  paneOver = false,
  bodyLayer = null,
  ownerGate = OWN_EVERY_TILE,
  windowShown = ALWAYS_SHOWN,
  keepAliveCap,
  handleRef,
  renderProbe,
  widthFloor,
}: TileHostProps) {
  const [store] = useState(() => new TileHostStore());
  const [handle] = useState(() => store.handle());
  useImperativeHandle(handleRef, () => handle, [handle]);

  const view = useMemo(
    () => readView(node, zoomPath, zoomFrom, cellTabs),
    [node, zoomPath, zoomFrom, cellTabs],
  );
  // Only a pin shows in the pane, and only while the pane has a place.
  const open = paneKey !== null && paneSlot !== null && pins.has(paneKey) ? paneKey : null;
  useLayoutEffect(
    () =>
      store.sync({ keysOf: view.keysOf, shown: (key) => view.active.has(key) }, open, windowShown),
    [store, view, open, windowShown],
  );

  // Bodies mount in the order first shown and keep their place, so React never moves one.
  const [mounted, setMounted] = useState<readonly string[]>([]);
  const missing = [...view.displayed, ...pins].filter((key) => !mounted.includes(key));
  if (missing.length > 0) setMounted([...mounted, ...new Set(missing)]);

  // Recency for the keep-alive: each body is stamped when it is on screen.
  const shownAt = useRef(new Map<string, number>());
  const clock = useRef(0);
  useLayoutEffect(() => {
    for (const key of view.displayed) shownAt.current.set(key, ++clock.current);
  }, [view]);

  // The keys the keep-alive evicted: one that mounts again starts over, and says so. Checked
  // before this commit's eviction, which marks keys still in `mounted`.
  useLayoutEffect(() => {
    for (const key of mounted) if (takeEvicted(key)) reportEvictedReload(key);
  }, [mounted]);
  // A key no cell or pin holds is closed: evicted, it opens fresh, never as a reload.
  const isOpen = useMemo(() => {
    const open = new Set(view.cells.flatMap(view.keysOf));
    return (key: string) => open.has(key) || pins.has(key);
  }, [view, pins]);
  useLayoutEffect(() => forgetClosedEvicted(isOpen), [isOpen]);
  // Each mounted key's closes and reopens: a key closed (no cell or pin holds it) and held again
  // counts one more open, which its body reads as `opens`. Only a close counts: when every key
  // open before changes at once, the tree was swapped (a team or org switch, a tree not loaded
  // yet), not closed, and its keys coming back are not reopens. (So the one tile of a tree closed
  // and opened again counts none.) Derived while rendering, so a reopen renders once.
  const [reopens, setReopens] = useState<{
    state: ReadonlyMap<string, "open" | "closed" | "away">;
    opens: ReadonlyMap<string, number>;
  }>(() => ({ state: new Map(), opens: new Map() }));
  {
    const before = reopens.state;
    const survived = mounted.some((key) => before.get(key) === "open" && isOpen(key));
    let changed = mounted.length !== before.size;
    const state = new Map<string, "open" | "closed" | "away">();
    const opens = new Map(reopens.opens);
    for (const key of mounted) {
      const was = before.get(key);
      let now: "open" | "closed" | "away";
      if (isOpen(key)) {
        now = "open";
        if (was === "closed") opens.set(key, (opens.get(key) ?? 0) + 1);
      } else if (was === "open") now = survived ? "closed" : "away";
      else now = was ?? "away";
      if (now !== was) changed = true;
      state.set(key, now);
    }
    for (const key of [...opens.keys()]) if (!state.has(key)) opens.delete(key);
    if (changed) setReopens({ state, opens });
  }
  const opens = reopens.opens;

  useLayoutEffect(() => {
    const hidden = mounted
      .filter((key) => !view.displayed.has(key))
      .sort((a, b) => (shownAt.current.get(a) ?? 0) - (shownAt.current.get(b) ?? 0));
    const evicted = evictHidden({
      hidden,
      cap: keepAliveCap,
      pins,
      keep: (key) => view.active.has(key),
    });
    if (evicted.length === 0) return;
    const gone = new Set(evicted);
    markEvicted([...gone].filter(isOpen));
    for (const key of gone) {
      shownAt.current.delete(key);
      store.forget(key);
    }
    setMounted((prev) => prev.filter((key) => !gone.has(key)));
  }, [mounted, view, pins, keepAliveCap, store, isOpen]);

  const rootRef = useCallback((root: HTMLDivElement | null) => store.attachRoot(root), [store]);

  useEffect(() => ownerGate.subscribe((keys) => store.ownersChanged(keys)), [ownerGate, store]);

  // Visibility edges reach the gate, which claims a body another window holds.
  const claimable = useMemo(() => [...view.active].filter((key) => !pins.has(key)), [view, pins]);
  useLayoutEffect(() => store.reportVisible(claimable, ownerGate), [store, claimable, ownerGate]);
  useLayoutEffect(() => () => store.reportVisible([], ownerGate), [store, ownerGate]);
  useEffect(() => windowShown.subscribe(store.refreshVisible), [store, windowShown]);

  const arrangement = useWidthFloor(store, node, widthFloor);

  // Rects: on each new tree and arrangement, then on every resize the observer sees.
  const drawn = arrangement.drawn;
  // The bodies' own layer, inside the body layer when one is given.
  const [tileLayer, setTileLayer] = useState<HTMLDivElement | null>(null);
  const layerEl = bodyLayer ?? tileLayer;
  // The tiles' divider at every split (the host mounts only with the tiles flag on), its hit
  // area drawn among the bodies, above those that cover the seam's sides and under a pane open
  // over the tiles.
  const tileDivider = useMemo<TileDividerOptions>(
    () => ({ hitLayer: tileLayer, subscribeLayout: store.subscribeMeasured }),
    [tileLayer, store],
  );
  useLayoutEffect(() => {
    store.registerLayer(bodyLayer);
    store.registerPaneSlot(paneSlot);
  }, [store, bodyLayer, paneSlot]);
  useLayoutEffect(() => store.measure(), [store, view, drawn, open, layerEl, paneOver]);

  const layer = (
    <div ref={setTileLayer} data-tile-layer="" className="pointer-events-none absolute inset-0 z-0">
      {mounted.map((key) => (
        <TileBody
          key={key}
          tileKey={key}
          shown={view.displayed.has(key) || key === open}
          inPane={key === open}
          paneOver={key === open && paneOver}
          pinned={pins.has(key)}
          opens={opens.get(key) ?? 0}
          store={store}
          ownerGate={ownerGate}
          renderBody={renderBody}
          renderSkeleton={renderSkeleton}
          renderSurface={renderSurface}
          wrapBody={wrapBody}
          renderProbe={renderProbe}
        />
      ))}
    </div>
  );

  return (
    <TileHostContext.Provider value={handle}>
      <SlotContext.Provider value={store}>
        <div ref={rootRef} data-tile-host="" className="relative isolate h-full w-full">
          <MosaicView
            node={node}
            renderLeaf={renderCell}
            onSizesCommit={onSizesCommit}
            zoomPath={zoomPath}
            zoomFrom={zoomFrom}
            minSizePx={minSizePx}
            resizeIdentity={resizeIdentity}
            arrangement={widthFloor ? arrangement.drawn : undefined}
            renderRail={widthFloor?.renderRail}
            renderRailName={widthFloor?.renderRailName}
            railSpacer={!!widthFloor?.railSpacer}
            onUnfold={arrangement.unfold}
            tileDivider={tileDivider}
          />
          {bodyLayer ? createPortal(layer, bodyLayer) : layer}
        </div>
      </SlotContext.Provider>
    </TileHostContext.Provider>
  );
}

const NONE_UNFOLDED: ReadonlySet<string> = new Set();

const sameArrangement = (a: TileArrangement, b: TileArrangement) =>
  a === b ||
  (a.rails.size === b.rails.size &&
    [...a.rails].every((id) => b.rails.has(id)) &&
    a.sizes.size === b.sizes.size &&
    [...a.sizes].every(([key, sizes]) => {
      const other = b.sizes.get(key);
      return (
        !!other &&
        other.length === sizes.length &&
        sizes.every((v, i) => Math.abs(v - other[i]) < 0.01)
      );
    }));

/** The host's width floor: the arrangement for its tree, its width and the tiles the person
 *  unfolded, set only when it changes, so a resize that keeps it renders nothing. */
function useWidthFloor(
  store: TileHostStore,
  node: MosaicNode | null,
  floor: TileWidthFloor | undefined,
) {
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(NONE_UNFOLDED);
  // None until the host has a width to solve over.
  const [drawn, setDrawn] = useState<TileArrangement | null>(null);
  const on = !!floor;
  const space = floor?.space;
  useLayoutEffect(() => {
    if (!space) return;
    const solve = () => {
      if (!(store.width > 0)) return;
      const at = space(store.width);
      const next = solveWidths(node, at, unfolded);
      setDrawn((prev) => (prev && sameArrangement(prev, next) ? prev : next));
      // Wide enough that nothing would fold: the person's unfolds are spent.
      if (unfolded.size > 0 && solveWidths(node, at, NONE_UNFOLDED).rails.size === 0)
        setUnfolded(NONE_UNFOLDED);
    };
    solve();
    return store.subscribeWidth(solve);
  }, [store, node, unfolded, space]);

  const onArrangement = useRef(floor?.onArrangement);
  useLayoutEffect(() => {
    onArrangement.current = floor?.onArrangement;
  });
  const unfold = useCallback(
    (id: string) => setUnfolded((prev) => (prev.has(id) ? prev : new Set(prev).add(id))),
    [],
  );
  const shown = on && drawn ? drawn : NO_ARRANGEMENT;
  useEffect(() => {
    if (on) onArrangement.current?.(shown, unfold);
  }, [on, shown, unfold]);
  return { drawn: shown, unfold };
}

interface TileBodyProps {
  tileKey: string;
  shown: boolean;
  /** Shown in the pane, not in a tile. */
  inPane: boolean;
  /** Shown in the pane while it is open over the tiles. */
  paneOver: boolean;
  /** Times the tile was closed and opened again while this body stayed mounted. */
  opens: number;
  pinned: boolean;
  store: TileHostStore;
  ownerGate: TileOwnerGate;
  renderBody: TileHostProps["renderBody"];
  renderSkeleton?: TileHostProps["renderSkeleton"];
  renderSurface?: TileHostProps["renderSurface"];
  wrapBody?: TileHostProps["wrapBody"];
  renderProbe?: TileBodyProbe;
}

/** One body's wrapper, redrawn only when the body shows or hides, or its owner changes. */
const TileBody = memo(function TileBody({
  tileKey,
  shown,
  inPane,
  paneOver,
  pinned,
  opens,
  store,
  ownerGate,
  renderBody,
  renderSkeleton,
  renderSurface,
  wrapBody: Wrap,
  renderProbe,
}: TileBodyProps) {
  renderProbe?.(tileKey, "render");
  useEffect(() => {
    renderProbe?.(tileKey, "mount");
    // Once per mount: the key is the body's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const subscribeOwner = useCallback(
    (changed: () => void) => store.subscribeOwner(tileKey, changed),
    [store, tileKey],
  );
  const owned = useSyncExternalStore(subscribeOwner, () => pinned || ownerGate.owns(tileKey));
  const claiming = useSyncExternalStore(
    subscribeOwner,
    () => !owned && (ownerGate.claiming?.(tileKey) ?? false),
  );

  // The wrapper's place is written to its style, never rendered.
  const wrapper = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const place = (rect: TileRect) => {
      const style = wrapper.current?.style;
      if (!style) return;
      style.left = `${rect.x}px`;
      style.top = `${rect.y}px`;
      style.width = `${rect.width}px`;
      style.height = `${rect.height}px`;
      // How far this body stops short of the layer's foot: what a panel over the foot covers of
      // it is the panel's cover less this (`--cs-under-bottom` readers subtract it).
      style.setProperty("--cs-tile-foot", `${Math.max(0, rect.foot)}px`);
      // A folded tile's body stays mounted, out of sight. One that never had a size has none to
      // hide.
      style.display = rect.folded && rect.width > 0 && rect.height > 0 ? "none" : "";
    };
    const rect = store.getTileRect(tileKey);
    if (rect) place(rect);
    return store.subscribeTileRect(tileKey, place);
  }, [store, tileKey]);
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      wrapper.current = element;
      store.registerBody(tileKey, element);
    },
    [store, tileKey],
  );

  const [loading, setLoading] = useState(false);
  const [wasReady, setWasReady] = useState(false);
  const reportLoading = useCallback((next: boolean) => {
    setLoading(next);
    if (!next) setWasReady(true);
  }, []);
  const context = useMemo<TileBodyContext>(
    () => ({ visible: shown, reportLoading, opens }),
    [shown, reportLoading, opens],
  );

  const skeleton = renderSkeleton?.(tileKey) ?? <PlainSkeleton />;
  // A loading flip renders this wrapper, never the body: its element holds while these do.
  const body = useMemo(
    () => (owned ? renderBody(tileKey, context) : null),
    [owned, renderBody, tileKey, context],
  );
  const greyed = owned && loading && wasReady;

  return (
    <div
      ref={ref}
      data-tile-body={tileKey}
      data-tile-shown={shown ? "true" : "false"}
      data-tile-pane={inPane ? (paneOver ? "over" : "") : undefined}
      // The pane takes focus as it opens, so Esc reaches the page.
      tabIndex={inPane ? -1 : undefined}
      className={
        paneOver
          ? "absolute z-10 border-l border-border bg-background shadow-xl outline-none"
          : inPane
            ? "absolute bg-background outline-none"
            : // Its own stacking context, so the body's z-indexed content (a terminal's
              // scrollbar) stays under the dividers' hit strips.
              "absolute isolate"
      }
      // A hidden body keeps its last place and size; inert keeps focus and find out of it too.
      inert={!shown}
      style={{
        visibility: shown ? "visible" : "hidden",
        pointerEvents: shown ? "auto" : "none",
      }}
    >
      <TileKeyContext.Provider value={tileKey}>
        <TileShownContext.Provider value={shown}>
          <div
            data-tile-content=""
            data-tile-loading={greyed ? "last-frame" : undefined}
            className="absolute inset-0"
            style={greyed ? { filter: "grayscale(1)", opacity: 0.5 } : undefined}
          >
            {owned &&
              (Wrap ? (
                <Wrap tileKey={tileKey} overlay={inPane}>
                  {body}
                </Wrap>
              ) : (
                body
              ))}
          </div>
          {owned ? (
            loading && <TileLoadingForm skeleton={wasReady ? null : skeleton} />
          ) : (
            <div data-tile-held="" className="absolute inset-0">
              {skeleton}
              {!claiming && (
                <div data-tile-surface={tileKey} className="absolute inset-0">
                  {renderSurface?.(tileKey)}
                </div>
              )}
            </div>
          )}
        </TileShownContext.Provider>
      </TileKeyContext.Provider>
    </div>
  );
});

/** The host's skeleton for a kind that has none of its own. */
function PlainSkeleton() {
  return <div data-tile-skeleton="plain" className="h-full w-full bg-muted/40" />;
}

/** Over a loading body: its skeleton when it has no last frame to show, and the word Loading
 *  once it has loaded a while. */
function TileLoadingForm({ skeleton }: { skeleton: ReactNode }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), TILE_LOADING_WORD_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div data-tile-loading-form="" className="absolute inset-0">
      {skeleton && (
        <div data-tile-loading="skeleton" className="absolute inset-0">
          {skeleton}
        </div>
      )}
      {late && (
        <span className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">
          Loading
        </span>
      )}
    </div>
  );
}
