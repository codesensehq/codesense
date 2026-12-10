// SPDX-License-Identifier: MIT
/**
 * Span: a tile group grown one band at a time, like a table cell's colspan and rowspan
 * (⌃⌘+arrow). Its edge on the arrow's side moves out to the next edge in its band: a group there
 * the band holds only in part gives up that strip and stays a rectangle, and one the band holds
 * whole is covered (`covered`). A span that would leave a group L-shaped or cut in two, or a
 * layout no straight cuts can draw, is refused.
 *
 * The op works on the leaves' rects in the unit square (`leafRects`), turned so the span always
 * runs right, and draws the tree again from the rects by straight cuts (`treeOfRects`), keeping
 * every size. Every function here is pure.
 */
import type { Axis, MosaicNode } from "./mosaic-tree";
import { leafRects, type TileDirection } from "./tile-keys";

const EPSILON = 1e-6;
const near = (a: number, b: number) => Math.abs(a - b) <= EPSILON;

/** A rect by its edges, in the unit square. */
interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** A span's result: the tree drawn again, and the groups it covered, gone from it. */
export interface Spanned {
  tree: MosaicNode;
  covered: string[];
}

/** The rect turned so a span `direction` runs right, and back: a mirror for left, a transpose
 *  for down, both for up. Each is its own inverse but the up turn, whose inverse is `back`. */
const TURNS: Record<TileDirection, { there: (b: Box) => Box; back: (b: Box) => Box }> = {
  right: { there: (b) => b, back: (b) => b },
  left: { there: mirror, back: mirror },
  down: { there: transpose, back: transpose },
  up: { there: (b) => mirror(transpose(b)), back: (b) => transpose(mirror(b)) },
};

function mirror(b: Box): Box {
  return { x0: 1 - b.x1, y0: b.y0, x1: 1 - b.x0, y1: b.y1 };
}

function transpose(b: Box): Box {
  return { x0: b.y0, y0: b.x0, x1: b.y1, y1: b.x1 };
}

/** Group `cell` spanned one band `direction`, or null where there is nothing to span into or
 *  the span is refused. */
export function spanToward(
  tree: MosaicNode | null,
  cell: string,
  direction: TileDirection,
): Spanned | null {
  if (tree?.kind !== "split") return null;
  const turn = TURNS[direction];
  const boxes = new Map<string, Box>();
  for (const [id, r] of leafRects(tree)) {
    boxes.set(id, turn.there({ x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h }));
  }
  const spanned = spanRight(boxes, cell);
  if (!spanned) return null;
  const back = new Map([...spanned.boxes].map(([id, b]) => [id, turn.back(b)] as const));
  const next = treeOfRects(back, tree.axis);
  return next ? { tree: next, covered: spanned.covered } : null;
}

/** `cell`'s right edge moved out to the next edge in its band. */
function spanRight(
  boxes: ReadonlyMap<string, Box>,
  cell: string,
): { boxes: Map<string, Box>; covered: string[] } | null {
  const me = boxes.get(cell);
  if (!me || near(me.x1, 1)) return null;
  const overlaps = (b: Box) => Math.min(b.y1, me.y1) - Math.max(b.y0, me.y0) > EPSILON;
  const touching = [...boxes].filter(([id, b]) => id !== cell && near(b.x0, me.x1) && overlaps(b));
  if (touching.length === 0) return null;
  const edge = Math.min(...touching.map(([, b]) => b.x1));
  const next = new Map(boxes);
  const covered: string[] = [];
  for (const [id, b] of touching) {
    if (b.y0 >= me.y0 - EPSILON && b.y1 <= me.y1 + EPSILON) {
      // Inside the band: covered whole, or narrowed from the left.
      if (near(b.x1, edge)) covered.push(id);
      else next.set(id, { ...b, x0: edge });
      continue;
    }
    // Past the band: it keeps what lies above or below the band, which must be all of its
    // width and on one side only, so it stays a rectangle.
    const above = b.y0 < me.y0 - EPSILON;
    const below = b.y1 > me.y1 + EPSILON;
    if (!near(b.x1, edge) || (above && below)) return null;
    next.set(id, above ? { ...b, y1: me.y0 } : { ...b, y0: me.y1 });
  }
  for (const id of covered) next.delete(id);
  next.set(cell, { ...me, x1: edge });
  return { boxes: next, covered };
}

/**
 * The split tree that draws `rects`, which tile the unit square, by straight cuts: each box is
 * cut at every line no rect crosses, along `prefer` when it can be, else the other way, its
 * children then preferring the other way. Each split's sizes are its slabs' shares. Null when a
 * box has no straight cut, as a pinwheel has none.
 */
export function treeOfRects(
  rects: ReadonlyMap<string, Box>,
  prefer: Axis = "row",
): MosaicNode | null {
  return cut([...rects.keys()], rects, { x0: 0, y0: 0, x1: 1, y1: 1 }, prefer);
}

function cut(
  ids: string[],
  rects: ReadonlyMap<string, Box>,
  box: Box,
  prefer: Axis,
): MosaicNode | null {
  if (ids.length === 1) return { kind: "leaf", id: ids[0] };
  for (const axis of [prefer, prefer === "row" ? "column" : "row"] as const) {
    // A row lays its children side by side, so it cuts at x; a column at y.
    const lo = (b: Box) => (axis === "row" ? b.x0 : b.y0);
    const hi = (b: Box) => (axis === "row" ? b.x1 : b.y1);
    const lines = [...new Set(ids.map((id) => lo(rects.get(id)!)))]
      .filter((at) => at > lo(box) + EPSILON)
      .filter((at) =>
        ids.every(
          (id) => !(lo(rects.get(id)!) < at - EPSILON && hi(rects.get(id)!) > at + EPSILON),
        ),
      )
      .sort((a, b) => a - b);
    if (lines.length === 0) continue;
    const edges = [lo(box), ...lines, hi(box)];
    const children: MosaicNode[] = [];
    const sizes: number[] = [];
    for (let i = 0; i < edges.length - 1; i++) {
      const slab: Box =
        axis === "row"
          ? { ...box, x0: edges[i], x1: edges[i + 1] }
          : { ...box, y0: edges[i], y1: edges[i + 1] };
      const inside = ids.filter((id) => {
        const r = rects.get(id)!;
        return lo(r) >= lo(slab) - EPSILON && hi(r) <= hi(slab) + EPSILON;
      });
      const child = cut(inside, rects, slab, axis === "row" ? "column" : "row");
      if (!child) return null;
      children.push(child);
      sizes.push(((edges[i + 1] - edges[i]) / (hi(box) - lo(box))) * 100);
    }
    return { kind: "split", axis, children, sizes };
  }
  return null;
}
