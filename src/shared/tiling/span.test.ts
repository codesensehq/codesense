// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { MosaicNode } from "./mosaic-tree";
import { spanToward, treeOfRects } from "./span";
import { leafRects, type TileDirection } from "./tile-keys";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (children: MosaicNode[], sizes?: number[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children,
  sizes: sizes ?? children.map(() => 100 / children.length),
});
const column = (children: MosaicNode[], sizes?: number[]): MosaicNode => ({
  kind: "split",
  axis: "column",
  children,
  sizes: sizes ?? children.map(() => 100 / children.length),
});
/** The tree with its sizes rounded, so float noise never fails an equality. */
const shape = (tree: MosaicNode | null | undefined): unknown =>
  tree?.kind === "split"
    ? {
        axis: tree.axis,
        children: tree.children.map(shape),
        sizes: tree.sizes.map((s) => Math.round(s * 1e6) / 1e6),
      }
    : tree?.id;
const rounded = (tree: MosaicNode | null | undefined) =>
  [...leafRects(tree ?? null)].map(([id, r]) =>
    [id, r.x, r.y, r.w, r.h].map((v) => (typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)),
  );

// col 1 holds a over b; cols 2 and 3 hold c and d.
const START = row([column([leaf("a"), leaf("b")]), leaf("c"), leaf("d")]);

describe("spanToward", () => {
  it("right takes the next column in its band only: c keeps the top", () => {
    const spanned = spanToward(START, "b", "right");
    expect(spanned?.covered).toEqual([]);
    expect(shape(spanned?.tree)).toEqual(
      shape(
        row(
          [column([row([leaf("a"), leaf("c")], [50, 50]), leaf("b")]), leaf("d")],
          [200 / 3, 100 / 3],
        ),
      ),
    );
    const rects = leafRects(spanned!.tree);
    expect(rects.get("a")).toMatchObject({ x: 0, y: 0, h: 0.5 });
    expect(rects.get("c")?.x).toBeCloseTo(1 / 3);
    expect(rects.get("c")?.h).toBeCloseTo(0.5);
    expect(rects.get("b")?.w).toBeCloseTo(2 / 3);
  });

  it("left from c, full height, covers both groups of col 1", () => {
    expect(spanToward(START, "c", "left")?.covered.sort()).toEqual(["a", "b"]);
  });

  it("covers a group the band holds whole", () => {
    const spanned = spanToward(START, "c", "right");
    expect(spanned?.covered).toEqual(["d"]);
    expect(shape(spanned?.tree)).toEqual(
      shape(row([column([leaf("a"), leaf("b")]), leaf("c")], [100 / 3, 200 / 3])),
    );
  });

  it("each direction is the right span turned: up, down and left on the transpose and mirror", () => {
    // The transpose of START: row 1 holds a beside b; rows 2 and 3 hold c and d.
    const rows = column([row([leaf("a"), leaf("b")]), leaf("c"), leaf("d")]);
    const down = spanToward(rows, "b", "down");
    expect(rounded(down?.tree)).toEqual(
      rounded(
        column([row([column([leaf("a"), leaf("c")]), leaf("b")]), leaf("d")], [200 / 3, 100 / 3]),
      ),
    );
    const mirrored = row([leaf("d"), leaf("c"), column([leaf("a"), leaf("b")])]);
    const left = spanToward(mirrored, "b", "left");
    expect(rounded(left?.tree)).toEqual(
      rounded(
        row([leaf("d"), column([row([leaf("c"), leaf("a")]), leaf("b")])], [100 / 3, 200 / 3]),
      ),
    );
    const up = spanToward(column([leaf("d"), leaf("c"), row([leaf("a"), leaf("b")])]), "b", "up");
    expect(rounded(up?.tree)).toEqual(
      rounded(
        column([leaf("d"), row([column([leaf("c"), leaf("a")]), leaf("b")])], [100 / 3, 200 / 3]),
      ),
    );
  });

  it("is nothing at the window's edge or for a group not in the tree", () => {
    expect(spanToward(START, "d", "right")).toBeNull();
    expect(spanToward(START, "a", "up")).toBeNull();
    expect(spanToward(START, "x", "right")).toBeNull();
    expect(spanToward(leaf("a"), "a", "right")).toBeNull();
  });

  it("refuses a span that would leave a group L-shaped or cut in two", () => {
    // b's band is the middle third of c, which would cut c in two.
    const middle = row([column([leaf("a"), leaf("b"), leaf("e")]), leaf("c")]);
    expect(spanToward(middle, "b", "right")).toBeNull();
    // b's band (the bottom half) takes m's column up to m's edge, but n above it runs on past
    // that edge: n would be left an L.
    const l = row(
      [column([leaf("a"), leaf("b")]), column([leaf("n"), row([leaf("m"), leaf("p")])], [75, 25])],
      [100 / 3, 200 / 3],
    );
    expect(spanToward(l, "b", "right")).toBeNull();
  });
});

describe("treeOfRects", () => {
  it("draws START back from its own rects", () => {
    const rects = new Map(
      [...leafRects(START)].map(([id, r]) => [
        id,
        { x0: r.x, y0: r.y, x1: r.x + r.w, y1: r.y + r.h },
      ]),
    );
    expect(shape(treeOfRects(rects, "row"))).toEqual(shape(START));
  });

  it("is null for a pinwheel, which no straight cut draws", () => {
    const pinwheel = new Map([
      ["a", { x0: 0, y0: 0, x1: 2 / 3, y1: 1 / 3 }],
      ["b", { x0: 2 / 3, y0: 0, x1: 1, y1: 2 / 3 }],
      ["c", { x0: 1 / 3, y0: 2 / 3, x1: 1, y1: 1 }],
      ["d", { x0: 0, y0: 1 / 3, x1: 1 / 3, y1: 1 }],
      ["e", { x0: 1 / 3, y0: 1 / 3, x1: 2 / 3, y1: 2 / 3 }],
    ]);
    expect(treeOfRects(pinwheel)).toBeNull();
  });
});

const ways: TileDirection[] = ["left", "right", "up", "down"];
it("never loses or doubles a group", () => {
  for (const cell of ["a", "b", "c", "d"]) {
    for (const way of ways) {
      const spanned = spanToward(START, cell, way);
      if (!spanned) continue;
      const ids = [...leafRects(spanned.tree).keys(), ...spanned.covered].sort();
      expect(ids, `${cell} ${way}`).toEqual(["a", "b", "c", "d"]);
    }
  }
});
