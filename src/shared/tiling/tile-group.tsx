// SPDX-License-Identifier: MIT
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useGroupRef, type Layout } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScopedPortal } from "@/shared/lib/warm-scopes/owning-scope";

// ---------------------------------------------------------------------------
// TileGroup: the reusable split tiling primitive (one group of a mosaic).
//
// Built on `react-resizable-panels` (via @/components/ui/resizable) so the
// hard parts come for free: conditionally-rendered panels renormalize the
// group (AC-2 — reflow, no empty cells), dragging a separator resizes (AC-4),
// `onLayoutChanged` commits sizes on release (R-2). A "tile" is a generic slot
// (`renderTile`) so a future terminal-LEVEL split nests the same group without a
// rewrite (R-4 / re-anchor note). Zoom/expand is NOT here — that's an overlay
// above the group, specced as the proper toggle in SW-EW-4.
// ---------------------------------------------------------------------------

export interface TileLike {
  /** Stable identity — the workspace id in SW-EW-3 (workspace-level split).
   *  Also the react-resizable-panels Panel `id` (Layout is keyed by it). */
  key: string;
}

/** The tiles' own divider, set only by the tile host (with tiles on): a 9 px hit area over the
 *  gap that lights on hover and while held, the resize pointer, and the split as percentages
 *  while it moves. Unset, a group draws today's handle. */
export interface TileDividerOptions {
  /** A key pressed on divider `index` (the divider's arrow steps ride here). */
  onKeyDown?: (index: number, event: KeyboardEvent<HTMLElement>) => void;
  /** Divider `index` was double-clicked, after its pair evened. */
  onDoubleClick?: (index: number) => void;
  /** The layer the tile bodies are drawn in, above the tiles. Given, each divider draws its hit
   *  area there, over the bodies' edges, so a pointer can reach it; not given, in its separator. */
  hitLayer?: HTMLElement | null;
  /** Calls `changed` each time the tiles are measured (a resize of the window, the tiles or the
   *  layer); returns its unsubscribe. A hit area in the layer re-measures on it. */
  subscribeLayout?: (changed: () => void) => () => void;
}

/** Set on the document element while a tile or tab drag is live: a divider's hit area in the
 *  body layer then takes no pointer, so the drag's zones hit-test as drawn. */
export const TILE_DRAGGING_ATTR = "data-tile-dragging";

/** What moved a split's sizes: a divider's drag let go, its double-click's even-out, or a key on
 *  it. */
export type SizesCommitCause = "release" | "even" | "key";

/** The tiles' divider's hit area across the gap, in pixels. */
const TILE_DIVIDER_HIT_PX = 9;

/** A mouse's resize target is the hit area; a finger's stays the library's own. */
const TILE_DIVIDER_TARGET = { fine: TILE_DIVIDER_HIT_PX, coarse: 20 };

/** The live layout while a divider moves, in tile order, to the one divider held. */
interface LiveSplit {
  listen: (listener: (sizes: number[]) => void) => () => void;
  emit: (sizes: number[]) => void;
}

function liveSplitChannel(): LiveSplit {
  const listeners = new Set<(sizes: number[]) => void>();
  return {
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (sizes) => {
      for (const listener of listeners) listener(sizes);
    },
  };
}

export interface TileRenderContext {
  index: number;
}

interface TileGroupProps<T extends TileLike> {
  /** Ordered foreground tiles. One `ResizablePanel` is rendered per tile. */
  tiles: T[];
  direction: "row" | "column";
  /** Persisted percent sizes (parallel to `tiles`); reconciled to the live
   *  tile count (R-3). */
  sizes: number[];
  /** Commit new sizes (store setter persists, debounced) — AC-9. `cause` says what moved them. */
  onSizesCommit: (sizes: number[], cause: SizesCommitCause) => void;
  renderTile: (tile: T, ctx: TileRenderContext) => ReactNode;
  /** Minimum tile size as a percent of the region. Default 10. */
  minSizePct?: number;
  /** Minimum tile size in pixels along the group's axis; replaces `minSizePct`
   *  when set (a readable floor that holds whatever the region's size). */
  minSizePx?: number;
  /** SW-EW-4 AC-1: key of the zoomed (full-region) tile, or null. Zoom is a
   *  pure CSS promotion (locked rule 4 — D-1): every panel stays MOUNTED with
   *  its stable key (no remount, no PTY/scrollback loss); the zoomed panel is
   *  forced to fill (`data-zoom="active"` → `flex:1`) and the siblings are
   *  collapsed (`data-zoom="collapsed"` → `display:none`) plus handles hidden.
   *  Driven via `data-zoom` so the rule lands on the OUTER `[data-panel]` flex-
   *  item (SW-EW-21). The library keeps its size bookkeeping, so restore is
   *  instant + lossless. A `zoomedKey` not in `tiles` is ignored (R-5). */
  zoomedKey?: string | null;
  /** The group is out of play — it sits inside a collapsed sibling of a zoomed
   *  tile (rendered `display:none`) — so none of its dividers may resize. */
  disabled?: boolean;
  /** Gesture ownership for a persistent group whose layout changes teams. */
  resizeIdentity?: string;
  /** What the group draws instead of `sizes` while the width solver holds a tile at the floor
   *  or folds one to a rail (parallel to `tiles`). Drawn only: a divider release commits the
   *  stored `sizes` with just the two shares either side of that divider changed. */
  drawnSizes?: readonly number[];
  /** Tiles folded to a rail, drawn `railPx` wide. */
  railKeys?: ReadonlySet<string>;
  railPx?: number;
  /** A rail was dragged back out. */
  onUnfold?: (key: string) => void;
  /** The tiles' divider in place of today's handle (see `TileDividerOptions`). */
  tileDivider?: TileDividerOptions;
}

/**
 * Reconcile persisted sizes to the live tile count — the layout the group is
 * seeded with and held to (react-resizable-panels renormalizes the live layout
 * itself on add/remove, which is what actually guarantees AC-2's no-empty-cells
 * reflow). This keeps a restored layout sane and never feeds a stale/desynced
 * array (R-3):
 *   - 0 tiles → [] (no dead cell)
 *   - length mismatch (a tile was added/removed since persist) → even split
 *   - length match → normalize to sum 100 (defends against rounding drift)
 */
export function reconcileSizes(sizes: number[], count: number): number[] {
  if (count <= 0) return [];
  const even = Array.from({ length: count }, () => 100 / count);
  if (sizes.length !== count) return even;
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (sum <= 0) return even;
  return sizes.map((s) => (s / sum) * 100);
}

/** How far (in percent) a live layout may drift from the given sizes and still
 *  count as the same layout — rounding in the library never echoes back as a change. */
const LAYOUT_TOLERANCE_PCT = 0.1;

function sameLayout(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= LAYOUT_TOLERANCE_PCT);
}

export function TileGroup<T extends TileLike>({
  tiles,
  direction,
  sizes,
  onSizesCommit,
  renderTile,
  minSizePct = 10,
  minSizePx,
  zoomedKey,
  disabled = false,
  resizeIdentity,
  drawnSizes,
  railKeys,
  railPx = 30,
  onUnfold,
  tileDivider,
}: TileGroupProps<T>) {
  const groupRef = useGroupRef();
  // The layout as it moves goes to the held divider only: nothing else renders, nothing is
  // stored, until the release commits once.
  const [liveSplit] = useState(liveSplitChannel);
  const stored = reconcileSizes(sizes, tiles.length);
  const drawn =
    drawnSizes && drawnSizes.length === tiles.length
      ? reconcileSizes([...drawnSizes], tiles.length)
      : null;
  // The layout the group is held to: the solver's while it draws one, else the stored sizes.
  const reconciled = drawn ?? stored;
  const layoutFor = (values: number[]): Layout =>
    Object.fromEntries(tiles.map((t, i) => [t.key, values[i]]));
  const inTileOrder = (layout: Layout): number[] =>
    tiles.map((t) => layout[t.key]).filter((v): v is number => v != null);

  // The sizes are the one truth: when they change under a mounted group (a preset
  // that evens, a restored layout, a resize elsewhere), apply them to it. The
  // group's own drags arrive back here as the same sizes, so this never loops.
  // While the group still holds another set of panels (one just added or
  // removed), it lays itself out from `defaultLayout` as it takes the new set.
  const sizesKey = reconciled.join(",");
  const tilesKey = tiles.map((t) => t.key).join(",");
  // The layout last re-asserted over one the group arrived at by itself, so a
  // layout its constraints clamp is asserted once, never in a loop.
  const assertedRef = useRef<number[] | null>(null);
  useLayoutEffect(() => {
    assertedRef.current = null;
    const group = groupRef.current;
    if (!group || tiles.length === 0) return;
    const live = group.getLayout();
    if (Object.keys(live).length !== tiles.length) return;
    const current = inTileOrder(live);
    if (current.length !== tiles.length) return;
    if (!sameLayout(current, reconciled)) group.setLayout(layoutFor(reconciled));
    // Keyed on the values, not the arrays' identity, which change every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizesKey, tilesKey, resizeIdentity]);

  // R-5: only treat zoom as active when the key is a LIVE tile (a stale id —
  // e.g. the zoomed workspace was closed — falls back to the normal split).
  const zoomActive = zoomedKey != null && tiles.some((t) => t.key === zoomedKey);

  // Only a layout the user made — a divider dragged or moved by keyboard — is
  // committed. The group also lays itself out on its own: on mount, and when a
  // set of panels it has held before comes back it replays the layout it last
  // had for that set. Those are not the user's, so the given sizes are put back.
  const userResizingRef = useRef(false);
  const resizeOwnerRef = useRef(resizeIdentity);
  if (resizeOwnerRef.current !== resizeIdentity) {
    resizeOwnerRef.current = resizeIdentity;
    userResizingRef.current = false;
  }
  const userResizeEndRef = useRef<(() => void) | null>(null);
  // The divider the person is dragging, by index, when they took hold of one.
  const dividerRef = useRef<number | null>(null);
  // What the next layout the person made comes from.
  const causeRef = useRef<SizesCommitCause>("release");
  useLayoutEffect(() => {
    userResizingRef.current = false;
    userResizeEndRef.current?.();
    return () => {
      userResizingRef.current = false;
      userResizeEndRef.current?.();
    };
  }, [resizeIdentity]);
  const beginUserResize = (event: { target: EventTarget; currentTarget: EventTarget }) => {
    // A press on a rail unfolds it: the layout it changes is drawn, never the person's.
    if (event.target instanceof Element && event.target.closest("[data-tile-rail]")) return;
    dividerRef.current = dividerIndex(event.currentTarget, event.target);
    causeRef.current = "release";
    userResizingRef.current = true;
    if (userResizeEndRef.current) return;
    // The group reports the drag's layout on release; the flag drops just after.
    const end = () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      userResizeEndRef.current = null;
      setTimeout(() => {
        userResizingRef.current = false;
      }, 0);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    userResizeEndRef.current = end;
  };
  const onSeparatorKey = (target: EventTarget) => {
    if (!(target instanceof Element) || !target.hasAttribute("data-separator")) return;
    dividerRef.current = target.parentElement ? dividerIndex(target.parentElement, target) : null;
    causeRef.current = "key";
    userResizingRef.current = true;
    setTimeout(() => {
      if (!userResizeEndRef.current) userResizingRef.current = false;
    }, 0);
  };

  const handleLayoutChanged = (layout: Layout) => {
    // Layout is keyed by panel id; serialize back to tile order so the
    // persisted array stays parallel to `tiles`. A layout that is already the
    // given sizes is not a change; one that doesn't fill the region (an
    // unmeasured group) is not a layout.
    const ordered = inTileOrder(layout);
    if (ordered.length !== tiles.length || Object.keys(layout).length !== tiles.length) return;
    if (Math.abs(ordered.reduce((a, b) => a + b, 0) - 100) > 1) return;
    if (sameLayout(ordered, reconciled)) return;
    if (userResizingRef.current) {
      // An even-out commits itself, once, with the layout the group took.
      if (causeRef.current !== "even")
        onSizesCommit(drawn ? draggedPair(ordered) : ordered, causeRef.current);
      return;
    }
    if (assertedRef.current && sameLayout(ordered, assertedRef.current)) return;
    const group = groupRef.current;
    if (group) assertedRef.current = inTileOrder(group.setLayout(layoutFor(reconciled)));
  };

  // While the solver draws the split, a release changes only the two shares either side of the
  // dragged divider: every other tile, folded or held at the floor, keeps its stored share. A
  // rail dragged wider than a rail is unfolded.
  const draggedPair = (ordered: number[]): number[] => {
    const base = drawn ?? stored;
    const moved = ordered.map((v, i) => Math.abs(v - base[i]) > LAYOUT_TOLERANCE_PCT);
    const first = moved.indexOf(true);
    const held = dividerRef.current;
    const at = held !== null && held >= 0 && held < tiles.length - 1 ? held : Math.max(0, first);
    const pair = ordered[at] + ordered[at + 1];
    const total = stored[at] + stored[at + 1];
    const next = [...stored];
    next[at] = pair > 0 ? (total * ordered[at]) / pair : total / 2;
    next[at + 1] = total - next[at];
    for (const i of [at, at + 1]) {
      const key = tiles[i].key;
      if (railKeys?.has(key) && ordered[i] > base[i] + LAYOUT_TOLERANCE_PCT) onUnfold?.(key);
    }
    return next;
  };

  // Double-clicking a divider evens the two tiles either side of it.
  const evenPairAt = (index: number) => {
    const group = groupRef.current;
    if (!group) return;
    const current = inTileOrder(group.getLayout());
    if (current.length !== tiles.length) return;
    const half = (current[index] + current[index + 1]) / 2;
    const next = [...current];
    next[index] = half;
    next[index + 1] = half;
    causeRef.current = "even";
    userResizingRef.current = true;
    const applied = inTileOrder(group.setLayout(layoutFor(next)));
    userResizingRef.current = userResizeEndRef.current !== null;
    if (applied.length === tiles.length && !sameLayout(applied, reconciled))
      onSizesCommit(applied, "even");
  };

  if (tiles.length === 0) return null;

  return (
    <ResizablePanelGroup
      groupRef={groupRef}
      orientation={direction === "column" ? "vertical" : "horizontal"}
      // While a tile is zoomed (or the whole group is hidden) nothing here may
      // resize. The library finds its resize targets from panel GEOMETRY, and a
      // collapsed (`display:none`) panel measures as a 0×0 box at the window
      // origin, so it sorts first and the gap between it and the zoomed tile
      // reads as a separator spanning from the window edge to the tile — a
      // stray resize cursor (and a live drag) across whatever sits there, e.g.
      // the title bar above a full-screen CLI. Disabling the group drops it
      // from that hit-testing entirely.
      disabled={disabled || zoomActive}
      defaultLayout={layoutFor(reconciled)}
      onLayoutChanged={handleLayoutChanged}
      onLayoutChange={
        tileDivider
          ? (layout: Layout) => {
              liveSplit.emit(inTileOrder(layout));
            }
          : undefined
      }
      resizeTargetMinimumSize={tileDivider ? TILE_DIVIDER_TARGET : undefined}
      onPointerDownCapture={beginUserResize}
      onKeyDownCapture={(e) => onSeparatorKey(e.target)}
      className="h-full w-full"
    >
      {tiles.map((tile, i) => (
        <PanelWithHandle
          key={tile.key}
          tileKey={tile.key}
          isLast={i === tiles.length - 1}
          minSize={railKeys?.has(tile.key) ? railPx : (minSizePx ?? `${minSizePct}%`)}
          zoomActive={zoomActive}
          groupDisabled={disabled}
          isZoomed={tile.key === zoomedKey}
          onEvenPair={() => evenPairAt(i)}
          divider={
            tileDivider
              ? {
                  index: i,
                  direction,
                  live: liveSplit,
                  options: tileDivider,
                }
              : undefined
          }
        >
          {renderTile(tile, { index: i })}
        </PanelWithHandle>
      ))}
    </ResizablePanelGroup>
  );
}

/** The index of the divider `target` sits in, among `group`'s own, or null for none. */
function dividerIndex(group: EventTarget, target: EventTarget): number | null {
  if (!(group instanceof Element) || !(target instanceof Element)) return null;
  const separator = target.closest("[data-separator]");
  if (!separator || separator.parentElement !== group) return null;
  const all = [...group.children].filter((child) => child.hasAttribute("data-separator"));
  const index = all.indexOf(separator);
  return index >= 0 ? index : null;
}

interface PanelWithHandleProps {
  tileKey: string;
  isLast: boolean;
  /** A pixel count, or a `"N%"` share of the region. */
  minSize: number | string;
  /** SW-EW-4: some tile in the group is zoomed. */
  zoomActive: boolean;
  /** SW-EW-4: THIS panel is the zoomed one. */
  isZoomed: boolean;
  /** The whole group is hidden (a zoom elsewhere): its dividers take nothing. */
  groupDisabled?: boolean;
  /** Even this panel and the next (the separator after it was double-clicked). */
  onEvenPair: () => void;
  /** The tiles' divider after this panel, in place of today's handle. */
  divider?: {
    index: number;
    direction: "row" | "column";
    live: LiveSplit;
    options: TileDividerOptions;
  };
  children: ReactNode;
}

/** One resizable panel plus the separator that follows it (omitted on the last
 *  tile). `id` lets react-resizable-panels key its Layout across conditional
 *  add/remove. */
function PanelWithHandle({
  tileKey,
  isLast,
  minSize,
  zoomActive,
  isZoomed,
  groupDisabled = false,
  onEvenPair,
  divider,
  children,
}: PanelWithHandleProps) {
  // react-resizable-panels v4.8 treats a BARE NUMBER as pixels and a "%"-string
  // as a percentage. The starting sizes ride on the group's `defaultLayout`, not
  // on each panel's `defaultSize`: a panel with a default size makes the library's
  // own divider double-click snap back to it, and the double-click here evens the
  // pair instead.
  //
  // SW-EW-4/SW-EW-21 zoom (D-1): the panel STAYS MOUNTED either way (pure CSS,
  // no remount → PTY/scrollback intact). Zoom is driven via `data-zoom` rather
  // than `className`, because react-resizable-panels@4.8 puts `className` on the
  // INNER content div but spreads unknown props (`...rest`, incl. `data-*`) onto
  // the OUTER `[data-panel]` flex-item — and the OUTER element is the one that
  // owns panel width/flex. The `[data-panel][data-zoom=…]` rules in index.css
  // then collapse siblings (`display:none`) and grow the zoomed tile (`flex:1`).
  // `!important` beats the library's inline flex without touching its size model,
  // so un-zoom restores instantly + losslessly. `min-w-0 min-h-0` stays on the
  // zoomed INNER div (terminal fit); the non-zoom split path keeps className
  // undefined exactly as before.
  const isActiveZoom = zoomActive && isZoomed;
  const dataZoom = zoomActive ? (isActiveZoom ? "active" : "collapsed") : undefined;
  return (
    <>
      <ResizablePanel
        id={tileKey}
        minSize={minSize}
        data-zoom={dataZoom}
        className={isActiveZoom ? "min-w-0 min-h-0" : undefined}
      >
        {children}
      </ResizablePanel>
      {/* withHandle = a visible grip; the hover tint makes the otherwise 1px
          separator findable and signals it's draggable. Hidden while zoomed
          (no resizing a single full-region tile). */}
      {!isLast && divider && (
        <TileDivider {...divider} hidden={zoomActive || groupDisabled} onEvenPair={onEvenPair} />
      )}
      {!isLast && !divider && (
        <ResizableHandle
          withHandle
          onDoubleClick={onEvenPair}
          className={`bg-[var(--cs-sidebar-border,#30363d)] transition-colors hover:bg-[var(--cs-accent,#388bfd)] ${
            zoomActive ? "hidden" : ""
          }`}
        />
      )}
    </>
  );
}

interface TileDividerProps {
  index: number;
  direction: "row" | "column";
  live: LiveSplit;
  options: TileDividerOptions;
  hidden: boolean;
  onEvenPair: () => void;
}

/** One split's share either side of a divider, as whole percentages of the pair: "62 / 38". */
function pairReadout(sizes: readonly number[], index: number): string | null {
  const before = sizes[index];
  const after = sizes[index + 1];
  if (before == null || after == null || before + after <= 0) return null;
  const share = Math.round((before / (before + after)) * 100);
  return `${share} / ${100 - share}`;
}

/** Places `hit` on the 9 px band centred on `separator`, in `layer`'s own coordinates. */
function placeStrip(
  separator: HTMLElement | null,
  hit: HTMLElement | null,
  layer: HTMLElement | null,
  row: boolean,
) {
  if (!layer || !separator || !hit) return;
  const s = separator.getBoundingClientRect();
  const l = layer.getBoundingClientRect();
  const half = TILE_DIVIDER_HIT_PX / 2;
  const left = row ? s.left - l.left + s.width / 2 - half : s.left - l.left;
  const top = row ? s.top - l.top : s.top - l.top + s.height / 2 - half;
  Object.assign(hit.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${row ? TILE_DIVIDER_HIT_PX : s.width}px`,
    height: `${row ? s.height : TILE_DIVIDER_HIT_PX}px`,
  });
}

/** The tiles' divider over the separator: lit on hover and while held, the resize pointer over
 *  its 9 px hit area, and while held the split as percentages, kept here so a drag writes
 *  nothing per frame. Its keys and double-click go to `options` (the double-click after the
 *  pair evens).
 *
 *  With a hit layer the hit area is drawn there, above the bodies that cover the separator's
 *  sides. The panels library takes no press on an element above its group, so a press on the
 *  strip captures the pointer and is handed to the separator as the library's own press; the
 *  moves and the release follow the capture. */
function TileDivider({ index, direction, live, options, hidden, onEvenPair }: TileDividerProps) {
  const [hovered, setHovered] = useState(false);
  const [held, setHeld] = useState(false);
  const [readout, setReadout] = useState<string | null>(null);
  const row = direction === "row";
  const separator = useRef<HTMLDivElement | null>(null);
  const layer = options.hitLayer ?? null;
  const hitStrip = useRef<HTMLSpanElement | null>(null);
  // The strip is placed by writing its style, so a measure renders nothing: after each render (a
  // split's sizes changed), on a window resize and each time the host measures its tiles.
  const measure = useCallback(
    () => placeStrip(separator.current, hitStrip.current, layer, row),
    [layer, row],
  );
  useLayoutEffect(measure);
  // The strip mounts again when its hidden team is shown, with nothing here re-rendering, so it
  // is placed as it attaches.
  const attachStrip = useCallback(
    (el: HTMLSpanElement | null) => {
      hitStrip.current = el;
      placeStrip(separator.current, el, layer, row);
    },
    [layer, row],
  );
  const { subscribeLayout } = options;
  useEffect(() => {
    if (!layer) return;
    window.addEventListener("resize", measure);
    const unsubscribe = subscribeLayout?.(measure);
    return () => {
      window.removeEventListener("resize", measure);
      unsubscribe?.();
    };
  }, [measure, layer, subscribeLayout]);
  useEffect(() => {
    if (!held) return;
    const stopListening = live.listen((sizes) => {
      const next = pairReadout(sizes, index);
      if (next !== null) setReadout(next);
      measure();
    });
    const release = () => {
      setHeld(false);
      setReadout(null);
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      stopListening();
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, [held, index, live, measure]);
  const lit = hovered || held;
  const evenPair = () => {
    onEvenPair();
    options.onDoubleClick?.(index);
  };
  const press = (event: ReactPointerEvent<HTMLElement>) => {
    const el = separator.current;
    if (!el) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    el.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        button: event.button,
        buttons: event.buttons,
      }),
    );
  };
  const cursor = row ? "cursor-col-resize" : "cursor-row-resize";
  const readoutText = (className: string) =>
    readout !== null && (
      <span
        aria-hidden="true"
        data-divider-readout=""
        className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded bg-popover px-1.5 py-0.5 text-xs whitespace-nowrap text-popover-foreground tabular-nums shadow ${className}`}
      >
        {readout}
      </span>
    );
  // In the layer, the strip sits above the bodies and under a pane open over the tiles (z-10);
  // the readout is drawn in it, centred on the seam, so it paints over the bodies. Held, the
  // strip stacks over a crossing divider's, which would cover the readout where they meet.
  const strip =
    layer && !hidden ? (
      <ScopedPortal container={layer}>
        <span
          ref={attachStrip}
          aria-hidden="true"
          data-divider-hit=""
          data-lit={lit ? "true" : "false"}
          onPointerEnter={() => setHovered(true)}
          onPointerLeave={() => setHovered(false)}
          onPointerDown={press}
          onDoubleClick={evenPair}
          className={`pointer-events-auto absolute ${readout !== null ? "z-[6]" : "z-[5]"} ${cursor} [[data-tile-dragging]_&]:pointer-events-none`}
        >
          {readoutText("")}
        </span>
      </ScopedPortal>
    ) : null;
  // The strip is the handle's sibling, not its child: a portal still bubbles React events to
  // its parents, and the handle's own double-click would even the pair twice.
  return (
    <>
      {strip}
      <ResizableHandle
        elementRef={separator}
        data-tile-divider=""
        data-lit={lit ? "true" : "false"}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onPointerDown={() => setHeld(true)}
        onKeyDown={(event) => options.onKeyDown?.(index, event)}
        onDoubleClick={evenPair}
        className={`transition-colors ${lit ? "bg-accent" : "bg-border"} ${hidden ? "hidden" : ""}`}
      >
        {!layer && (
          <span
            aria-hidden="true"
            data-divider-hit=""
            className={`absolute z-20 ${cursor} ${
              row
                ? "inset-y-0 left-1/2 w-[9px] -translate-x-1/2"
                : "inset-x-0 top-1/2 h-[9px] -translate-y-1/2"
            }`}
          />
        )}
        {!layer && readoutText("pointer-events-none z-30")}
      </ResizableHandle>
    </>
  );
}
