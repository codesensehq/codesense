// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyClosed, applyKitOp, CLOSED_KEPT, KIT_OP_FAILED, kitOpProblem } from "./apply-kit-op";
import type { KitOp } from "./kit-op";
import { parseMosaicNode, serializeMosaicNode } from "./mosaic-tree";
import type { ClosedEntry } from "./tile-keys";

interface Table {
  shapes: { name: string; op: unknown; valid: boolean }[];
  apply: { name: string; before: unknown; op: KitOp; after?: unknown; fails?: true }[];
  closed: { name: string; before: ClosedEntry[]; op: KitOp; after: ClosedEntry[] }[];
  closedKept: number;
}

// The table `src-tauri/src/groups/ops_tests.rs` reads too.
const table: Table = JSON.parse(readFileSync("tests/fixtures/kit-ops.json", "utf8"));

const tree = (value: unknown) => (value === null ? null : parseMosaicNode(value));

/** `node` as the window's tree holds it: without a tile's tabs, which only the store keeps. */
const untabbed = (node: unknown): unknown => {
  if (!node || typeof node !== "object") return node;
  const { tabs: _tabs, active: _active, children, ...rest } = node as Record<string, unknown>;
  return Array.isArray(children) ? { ...rest, children: children.map(untabbed) } : rest;
};

describe("the kit ops' table", () => {
  it.each(table.shapes.map((row) => [row.name, row]))("shape: %s", (_, row) => {
    expect(kitOpProblem(row.op) === null).toBe(row.valid);
  });

  it.each(table.apply.map((row) => [row.name, row]))("apply: %s", (_, row) => {
    const result = applyKitOp(tree(row.before), row.op);
    if (row.fails) {
      expect(result).toBe(KIT_OP_FAILED);
      return;
    }
    expect(result).not.toBe(KIT_OP_FAILED);
    const after = result === null || result === KIT_OP_FAILED ? null : serializeMosaicNode(result);
    expect(after).toEqual(untabbed(row.after ?? null));
  });

  it.each(table.closed.map((row) => [row.name, row]))("closed: %s", (_, row) => {
    expect(applyClosed(row.before, row.op)).toEqual(row.after);
  });
});

// The window's tree holds no tabs: it commits these ops by leaf id, and the group store keeps a
// tile's tabs on that id (`a_tabbed_tile_keeps_its_tabs_through_move_swap_and_replace` in
// ops_tests.rs). So a tabbed tile's op must carry the tile's own leaf through whole.
describe("a tabbed tile's ops in the window", () => {
  const tabbed = {
    kind: "leaf",
    id: "ws-a",
    workspaceId: "ws-a",
    tabs: ["ws-a", "story-page:DEMO-63", "notes:scratch"],
    active: "story-page:DEMO-63",
  };
  const saved = {
    kind: "split",
    axis: "row",
    children: [
      tabbed,
      {
        kind: "split",
        axis: "column",
        children: [
          { kind: "leaf", id: "ws-b", workspaceId: "ws-b" },
          { kind: "leaf", id: "ws-c", workspaceId: "ws-c" },
        ],
        sizes: [30, 70],
      },
    ],
    sizes: [40, 60],
  };
  const ids = (op: KitOp) => {
    const result = applyKitOp(tree(saved), op);
    if (result === KIT_OP_FAILED || result === null) throw new Error("the op failed");
    return JSON.stringify(serializeMosaicNode(result)).match(/"id":"[^"]+"/g);
  };

  it("names the tile by its own leaf id, not one of its tabs", () => {
    expect(serializeMosaicNode(tree(tabbed)!)).toEqual({
      kind: "leaf",
      id: "ws-a",
      workspaceId: "ws-a",
    });
  });

  it("moves, swaps and replaces that leaf, and only it", () => {
    const target = { targetWorkspaceId: "ws-c", axis: "row", side: "after" } as const;
    expect(ids({ op: "move", leafId: "ws-a", target })).toEqual([
      '"id":"ws-b"',
      '"id":"ws-c"',
      '"id":"ws-a"',
    ]);
    expect(ids({ op: "swap", a: "ws-a", b: "ws-c" })).toEqual([
      '"id":"ws-c"',
      '"id":"ws-b"',
      '"id":"ws-a"',
    ]);
    expect(ids({ op: "replace", from: "ws-a", to: "ws-d" })).toEqual([
      '"id":"ws-d"',
      '"id":"ws-b"',
      '"id":"ws-c"',
    ]);
  });
});

describe("a refused tab set", () => {
  it("says why word for word as the store's `tabs_at` does", () => {
    const why = (tabs: unknown, active: string) =>
      kitOpProblem({ op: "tabs", leafId: "ws-a", tabs, active });
    expect(why("ws-a", "ws-a")).toBe('"tabs" is a list of tile refs');
    expect(why(["ws-a", ""], "ws-a")).toBe('"tabs" is a non-empty tile ref');
    expect(why(["ws-a", "ws-a"], "ws-a")).toBe('"tabs" lists each ref once');
    expect(why(["ws-a"], "notes:scratch")).toBe('"active" is one of "tabs", or empty with none');
  });
});

describe("the closed list", () => {
  const tab = (n: number): ClosedEntry => ({
    kind: "tab",
    tileKey: "ws-a",
    index: n,
    tab: `doc:acme:core/${n}.md`,
  });

  it("keeps as many closes as the store", () => {
    expect(CLOSED_KEPT).toBe(table.closedKept);
  });

  it("remembers the newest closes only", () => {
    let closed: readonly ClosedEntry[] = [];
    for (let n = 0; n < CLOSED_KEPT + 3; n++) {
      closed = applyClosed(closed, { op: "remember", entry: tab(n) });
    }
    expect(closed).toHaveLength(CLOSED_KEPT);
    expect(closed[0]).toEqual(tab(3));
    expect(closed.at(-1)).toEqual(tab(CLOSED_KEPT + 2));
  });

  it("never drops a minimized tile for the cap, and drops the oldest others instead", () => {
    const parked: ClosedEntry = {
      kind: "tile",
      tileKey: "ws-a",
      tabs: ["doc:acme:core/p.md"],
      active: "doc:acme:core/p.md",
      place: null,
      minimized: true,
      name: "calm-otter",
    };
    let closed: readonly ClosedEntry[] = applyClosed([], { op: "remember", entry: parked });
    for (let n = 0; n < CLOSED_KEPT + 3; n++) {
      closed = applyClosed(closed, { op: "remember", entry: tab(n) });
    }
    expect(closed[0]).toEqual(parked);
    expect(closed).toHaveLength(CLOSED_KEPT);
    expect(closed.at(1)).toEqual(tab(4));
    // Forgetting it takes it off the list, as for any entry.
    expect(applyClosed(closed, { op: "forget", entry: parked })).not.toContain(parked);
  });

  it("refuses a minimized entry whose flag is false or whose name is empty", () => {
    const entry = { kind: "tile", tileKey: "a", tabs: ["a"], active: "a", place: null };
    expect(
      kitOpProblem({ op: "remember", entry: { ...entry, minimized: true, name: "x" } }),
    ).toBeNull();
    expect(kitOpProblem({ op: "remember", entry: { ...entry, minimized: false } })).not.toBeNull();
    expect(kitOpProblem({ op: "remember", entry: { ...entry, name: "" } })).not.toBeNull();
  });

  it("hands back the list it was given when nothing in it changes", () => {
    const none = [tab(2)];
    expect(applyClosed(none, { op: "forget", entry: tab(1) })).toBe(none);
    expect(applyClosed(none, { op: "place", leafId: "ws-z" })).toBe(none);
  });
});
