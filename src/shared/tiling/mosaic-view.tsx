// SPDX-License-Identifier: MIT
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";

import { InfoTip } from "@/components/ui/tooltip";

import type { Axis, MosaicNode } from "./mosaic-tree";
import { stabilizeTree, type StableNode, type StableTree } from "./stabilize-tree";
import {
  TileGroup,
  type SizesCommitCause,
  type TileDividerOptions,
  type TileLike,
} from "./tile-group";
import { TILE_RAIL_PX } from "./size-class";
import { arrangementPathKey, NO_ARRANGEMENT, type TileArrangement } from "./width-solver";

// ---------------------------------------------------------------------------
// MosaicView — renders a mosaic tree as nested resizable groups. The one
// renderer for every mosaic on screen: the workspace mosaic (a leaf is a
// workspace's tile) and a workspace's tab grid (a leaf is one of its terminals), so
// both have the same dividers, the same drag feel and the same double-click to
// even a pair.
//
// Each render stabilizes the tree against the last one (`stabilizeTree`), and
// every node is memoized on its stable identity, so a change redraws only the
// splits on its path and the leaves it adds or moves. That holds while
// `renderLeaf` is a stable reference: a new one redraws every leaf.
// ---------------------------------------------------------------------------

/** Test-only: told each time a split renders, and when one mounts. */
export type MosaicRenderProbe = (key: string, phase: "render" | "mount") => void;

export interface MosaicViewProps {
  node: MosaicNode | null;
  /** What fills a leaf's region, by its id. Keep it stable (memoize it): a new
   *  function redraws every leaf. */
  renderLeaf: (id: string) => ReactNode;
  /** A divider was released: the split at `path` ([] = root) now has `sizes`. */
  onSizesCommit: (path: number[], sizes: number[], cause: SizesCommitCause) => void;
  /** The index trail to a zoomed leaf, which then fills the whole region. */
  zoomPath?: number[] | null;
  /** A pixel floor per split axis (a row's cells keep a width, a column's a
   *  height). Without it a tile keeps a percent floor. */
  minSizePx?: Record<Axis, number>;
  /** Cancels a resize gesture when a persistent mosaic changes owners. */
  resizeIdentity?: string;
  /** Test-only render counter for splits. */
  renderProbe?: MosaicRenderProbe;
  /** What the width solver draws beside `node` (`solveWidths`): rails and held sizes. Drawn
   *  only; a divider release still commits the stored shares, with only the dragged pair
   *  changed. With one set, each leaf sits in a wrapper a rail can hide. */
  arrangement?: TileArrangement;
  /** What a folded tile's rail shows: its tab's icon, and its count. */
  renderRail?: (id: string) => ReactNode;
  /** A folded tile's name: the rail's tooltip, and its accessible name as "Unfold <name>". */
  renderRailName?: (id: string) => ReactNode;
  /** Each rail holds its place only, empty and out of the accessibility tree: a view drawn
   *  under this one draws the rail a person sees and clicks. */
  railSpacer?: boolean;
  /** A rail was clicked or dragged back out. */
  onUnfold?: (id: string) => void;
  /** The tiles' divider at every split, in place of today's handle: set by the tile host only.
   *  Keep it stable: a new object redraws every split. */
  tileDivider?: TileDividerOptions;
}

interface MosaicContextValue {
  renderLeaf: (id: string) => ReactNode;
  minSizePx?: Record<Axis, number>;
  resizeIdentity?: string;
  tileDivider?: TileDividerOptions;
  commit: (split: StableNode, sizes: number[], cause: SizesCommitCause) => void;
  renderProbe?: MosaicRenderProbe;
  /** Set when an arrangement is drawn: the rails, and each split's drawn sizes by stable key. */
  folding?: {
    rails: ReadonlySet<string>;
    drawn: ReadonlyMap<string, readonly number[]>;
    renderRail?: (id: string) => ReactNode;
    renderRailName?: (id: string) => ReactNode;
    railSpacer: boolean;
    unfold: (id: string) => void;
  };
}

const MosaicContext = createContext<MosaicContextValue | null>(null);
/** The keys from the root to the zoomed leaf, or none. */
const ZoomTrailContext = createContext<readonly string[]>([]);
const NO_TRAIL: readonly string[] = [];

export function MosaicView({
  node,
  renderLeaf,
  onSizesCommit,
  zoomPath,
  minSizePx,
  resizeIdentity,
  renderProbe,
  arrangement,
  renderRail,
  renderRailName,
  railSpacer = false,
  onUnfold,
  tileDivider,
}: MosaicViewProps) {
  const committedRef = useRef<StableTree | null>(null);
  const tree = useMemo(() => stabilizeTree(committedRef.current, node), [node]);
  useLayoutEffect(() => {
    committedRef.current = tree;
  }, [tree]);

  // A commit finds its split's path in the tree on screen, so it holds whatever moved since.
  const onSizesCommitRef = useRef(onSizesCommit);
  useLayoutEffect(() => {
    onSizesCommitRef.current = onSizesCommit;
  }, [onSizesCommit]);
  const commit = useCallback((split: StableNode, sizes: number[], cause: SizesCommitCause) => {
    const root = committedRef.current?.root;
    const path = root ? pathTo(root, split) : null;
    if (path) onSizesCommitRef.current(path, sizes, cause);
  }, []);

  const onUnfoldRef = useRef(onUnfold);
  useLayoutEffect(() => {
    onUnfoldRef.current = onUnfold;
  }, [onUnfold]);
  const unfold = useCallback((id: string) => onUnfoldRef.current?.(id), []);
  const folds = arrangement !== undefined;
  const drawn = useMemo(
    () => (arrangement ? drawnByKey(tree.root, arrangement) : NO_DRAWN),
    [tree, arrangement],
  );
  const rails = arrangement?.rails;
  const folding = useMemo(
    () =>
      folds && rails ? { rails, drawn, renderRail, renderRailName, railSpacer, unfold } : undefined,
    [folds, rails, drawn, renderRail, renderRailName, railSpacer, unfold],
  );

  const minRow = minSizePx?.row;
  const minColumn = minSizePx?.column;
  const context = useMemo<MosaicContextValue>(
    () => ({
      renderLeaf,
      minSizePx:
        minRow === undefined || minColumn === undefined
          ? undefined
          : { row: minRow, column: minColumn },
      resizeIdentity,
      tileDivider,
      commit,
      renderProbe,
      folding,
    }),
    [renderLeaf, minRow, minColumn, resizeIdentity, tileDivider, commit, renderProbe, folding],
  );

  const trailKeys = zoomTrail(tree.root, zoomPath);
  const trailId = trailKeys.join("\u0000");
  // Keyed on the joined keys, so an equal trail keeps its identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const trail = useMemo(() => trailKeys, [trailId]);

  if (!tree.root) return null;
  return (
    <MosaicContext.Provider value={context}>
      <ZoomTrailContext.Provider value={trail}>
        <MosaicNodeView stable={tree.root} hidden={false} />
      </ZoomTrailContext.Provider>
    </MosaicContext.Provider>
  );
}

const NO_DRAWN: ReadonlyMap<string, readonly number[]> = new Map();

/** The arrangement's drawn sizes by the stable key of the split they draw; the one empty map
 *  when it draws none, so a tree change with nothing drawn changes no context. */
function drawnByKey(root: StableNode | null, arrangement: TileArrangement) {
  if (!root || arrangement === NO_ARRANGEMENT || arrangement.sizes.size === 0) return NO_DRAWN;
  const out = new Map<string, readonly number[]>();
  const walk = (at: StableNode, path: number[]) => {
    const sizes = arrangement.sizes.get(arrangementPathKey(path));
    if (sizes) out.set(at.key, sizes);
    at.children.forEach((child, i) => walk(child, [...path, i]));
  };
  walk(root, []);
  return out;
}

/** The keys along `zoomPath`, from the root to the zoomed node, or none when the path
 *  leaves the tree. */
function zoomTrail(root: StableNode | null, zoomPath: number[] | null | undefined) {
  if (!root || !zoomPath || zoomPath.length === 0) return NO_TRAIL;
  const keys = [root.key];
  let cur = root;
  for (const i of zoomPath) {
    const child = cur.children[i];
    if (!child) return NO_TRAIL;
    keys.push(child.key);
    cur = child;
  }
  return keys;
}

/** The index trail from `root` to `target`, by identity. */
function pathTo(root: StableNode, target: StableNode): number[] | null {
  if (root === target) return [];
  for (let i = 0; i < root.children.length; i++) {
    const sub = pathTo(root.children[i], target);
    if (sub) return [i, ...sub];
  }
  return null;
}

function useMosaic(): MosaicContextValue {
  const value = useContext(MosaicContext);
  if (!value) throw new Error("a mosaic node renders inside MosaicView");
  return value;
}

interface MosaicNodeViewProps {
  stable: StableNode;
  /** This node sits inside a collapsed sibling of the zoomed leaf (hidden), so
   *  its splits are out of play. */
  hidden: boolean;
}

/** One node of the tree, redrawn only when its stable node or `hidden` changes. */
const MosaicNodeView = memo(function MosaicNodeView({ stable, hidden }: MosaicNodeViewProps) {
  if (stable.node.kind === "leaf") return <MosaicLeafView id={stable.node.id} />;
  return <MosaicSplitView stable={stable} hidden={hidden} />;
});

function MosaicLeafView({ id }: { id: string }) {
  const { renderLeaf, folding } = useMosaic();
  if (!folding) return <MosaicLeaf id={id} renderLeaf={renderLeaf} />;
  // A folded leaf stays mounted, hidden, so whatever measures it reads no area; its rail draws
  // in its place.
  const folded = folding.rails.has(id);
  return (
    <>
      <div
        data-tile-folded={folded ? "" : undefined}
        className="h-full w-full"
        style={folded ? { display: "none" } : undefined}
      >
        <MosaicLeaf id={id} renderLeaf={renderLeaf} />
      </div>
      {folded && folding.railSpacer && (
        <div data-tile-rail-spacer={id} aria-hidden="true" className="h-full w-full" />
      )}
      {folded && !folding.railSpacer && <MosaicRail id={id} />}
    </>
  );
}

/** A folded tile's rail: what the caller draws, its name the tooltip, never text turned sideways.
 *  The name is a node the caller draws, so it follows the tile's tabs as the face does. */
function MosaicRail({ id }: { id: string }) {
  const { folding } = useMosaic();
  const labelId = useId();
  const name = folding?.renderRailName?.(id);
  return (
    <>
      <InfoTip label={name} side="left">
        {/* Clickable even in a host laid over the page that takes no input of its own. */}
        <button
          type="button"
          data-tile-rail={id}
          aria-label={name ? undefined : "Unfold this tile"}
          aria-labelledby={name ? labelId : undefined}
          onClick={() => folding?.unfold(id)}
          className="pointer-events-auto flex h-full w-full flex-col items-center gap-2 overflow-hidden border-x bg-muted/40 py-2 text-xs text-muted-foreground hover:bg-muted"
        >
          {folding?.renderRail?.(id)}
        </button>
      </InfoTip>
      {name && (
        <span id={labelId} hidden>
          Unfold {name}
        </span>
      )}
    </>
  );
}

/** A leaf's content, redrawn only for a new id or a new `renderLeaf`. */
const MosaicLeaf = memo(function MosaicLeaf({
  id,
  renderLeaf,
}: {
  id: string;
  renderLeaf: (id: string) => ReactNode;
}) {
  return <>{renderLeaf(id)}</>;
});

interface FrameTile extends TileLike {
  stable: StableNode;
}

function MosaicSplitView({ stable, hidden }: MosaicNodeViewProps) {
  const { minSizePx, resizeIdentity, tileDivider, commit, renderProbe, folding } = useMosaic();
  const trail = useContext(ZoomTrailContext);
  renderProbe?.(stable.key, "render");
  useEffect(() => {
    renderProbe?.(stable.key, "mount");
    // Once per mount: the key is the node's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { node } = stable;
  if (node.kind !== "split") return null;
  const tiles: FrameTile[] = stable.children.map((child) => ({ key: child.key, stable: child }));
  const railKeys = folding
    ? new Set(
        stable.children
          .filter((child) => child.node.kind === "leaf" && folding.rails.has(child.node.id))
          .map((child) => child.key),
      )
    : undefined;
  const drawnSizes = folding?.drawn.get(stable.key);
  const unfoldTile = (key: string) => {
    const child = stable.children.find((c) => c.key === key);
    if (child?.node.kind === "leaf") folding?.unfold(child.node.id);
  };

  // Two-level zoom: at each split on the trail to the zoomed leaf, zoom the
  // on-trail child so the zoomed leaf fills the whole region up the tree.
  const at = trail.indexOf(stable.key);
  const zoomedChildKey = at >= 0 && at + 1 < trail.length ? trail[at + 1] : null;
  const zoomedHere = zoomedChildKey != null && tiles.some((tile) => tile.key === zoomedChildKey);

  return (
    <TileGroup
      tiles={tiles}
      resizeIdentity={resizeIdentity}
      direction={node.axis}
      sizes={node.sizes}
      onSizesCommit={(sizes, cause) => commit(stable, sizes, cause)}
      zoomedKey={zoomedChildKey}
      disabled={hidden}
      minSizePx={minSizePx?.[node.axis]}
      drawnSizes={drawnSizes}
      railKeys={node.axis === "row" ? railKeys : undefined}
      railPx={TILE_RAIL_PX}
      onUnfold={unfoldTile}
      tileDivider={tileDivider}
      renderTile={(tile) => (
        <MosaicNodeView
          stable={tile.stable}
          hidden={hidden || (zoomedHere && tile.key !== zoomedChildKey)}
        />
      )}
    />
  );
}
