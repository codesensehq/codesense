// SPDX-License-Identifier: MIT
/**
 * A tile's tabs through a restart, with the tiles flag on: the window saves them in the layout's
 * group file as `tabs` ops, and a launch puts them back in the cells. A fake group store applies
 * the ops as the Rust store does and hands the head back as the file holds it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyKitOp, KIT_OP_FAILED } from "@/shared/tiling/apply-kit-op";
import type { KitOp } from "@/shared/tiling/kit-op";
import { serializeMosaicNode, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { CellTabsMap } from "@/shared/tiling/tile-tabs";

const commands = vi.hoisted(() => ({ groupRead: vi.fn(), groupCommit: vi.fn() }));
vi.mock("@/tauri/commands", () => commands);
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
vi.mock("@/features/dashboard/lib/live-hub", () => ({ liveHub: { watch: () => () => {} } }));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: () => Promise.resolve(() => {}),
}));

import {
  flushGroupCommits,
  hydrateLayouts,
  resetLayoutClientForTests,
  saveLayout,
  type LayoutSlices,
  type LayoutTarget,
} from "./layout-store-client";
import { cellsOfTeam, useTileCellTabs } from "./tile-cell-tabs";

const TEAM = "acme:app";
const FG: LayoutTarget = { kind: "foreground", teamKey: TEAM, railKey: null };
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  children: [leaf("ws-a"), leaf("ws-b")],
  sizes: [50, 50],
};

const STORY = "story-page:DEMO-63";
const NOTES = "notes:scratch";
const PLAN = "doc:acme:app/plan.md";
const AGENT = "agent:acme:app/builder";
const SHELL = "tab-7";

/** The group store: its tree, each leaf's tabs and its rev, changed only by ops. */
const store = vi.hoisted(() => ({
  rev: 0,
  tree: null as unknown,
  tabs: new Map<string, { tabs: string[]; active: string }>(),
}));

/** The head as the file holds it: each tabbed leaf with its tabs. */
function head() {
  const withTabs = (node: Record<string, unknown>): Record<string, unknown> => {
    if (Array.isArray(node.children)) {
      return { ...node, children: node.children.map((c) => withTabs(c)) };
    }
    const tabs = store.tabs.get(node.id as string);
    return tabs ? { ...node, ...tabs } : node;
  };
  const tree = serializeMosaicNode(store.tree as MosaicNode | null);
  return { rev: store.rev, tree: tree && withTabs(tree as unknown as Record<string, unknown>) };
}

function commit(_org: string, _file: unknown, base: number, ops: KitOp[]) {
  if (base !== store.rev) return { conflict: { collided: false } };
  let tree = store.tree as MosaicNode | null;
  for (const op of ops) {
    const next = applyKitOp(tree, op);
    if (next === KIT_OP_FAILED) throw new Error(`${op.op} can't run`);
    tree = next;
    if (op.op === "tabs") {
      if (op.tabs.length === 0) store.tabs.delete(op.leafId);
      else store.tabs.set(op.leafId, { tabs: op.tabs, active: op.active });
    }
    if (op.op === "close" || op.op === "closeToNeighbour") store.tabs.delete(op.leafId);
  }
  store.tree = tree;
  return { rev: ++store.rev };
}

const tabOps = () =>
  commands.groupCommit.mock.calls.flatMap((call) =>
    (call[3] as KitOp[]).filter((op) => op.op === "tabs"),
  );

function state(): LayoutSlices {
  return {
    workspaces: { [TEAM]: [] },
    activeWorkspace: {},
    foregroundLayout: {},
    foregroundLayoutByRail: {},
    tabGridLayout: {},
  } as unknown as LayoutSlices;
}

/** A launch: the client and the cells start empty, and the layouts hydrate from the store. */
async function launch() {
  resetLayoutClientForTests();
  useTileCellTabs.setState({ byTeam: {} });
  const s = state();
  await hydrateLayouts(s, (update) => Object.assign(s, update(s)));
  return s;
}

const cells = (): CellTabsMap => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const setCells = (entries: Record<string, { keys: string[]; active: string }>) =>
  useTileCellTabs.getState().update(TEAM, (c) => {
    const next = new Map(c);
    for (const [cell, tabs] of Object.entries(entries)) next.set(cell, tabs);
    return next;
  });

beforeEach(() => {
  store.rev = 1;
  store.tree = TREE;
  store.tabs = new Map();
  commands.groupRead.mockReset().mockImplementation(async () => head());
  commands.groupCommit
    .mockReset()
    .mockImplementation(async (...args: unknown[]) =>
      commit(...(args as Parameters<typeof commit>)),
    );
});

afterEach(async () => {
  await flushGroupCommits();
  resetLayoutClientForTests();
  useTileCellTabs.setState({ byTeam: {} });
  vi.useRealTimers();
});

describe("a tile's tabs through a restart", () => {
  it("come back in order with the tab each tile showed, for every tile", async () => {
    await launch();
    setCells({
      "ws-a": { keys: ["ws-a", STORY, NOTES, PLAN], active: NOTES },
      "ws-b": { keys: [PLAN.replace("plan", "spec"), "ws-b"], active: "ws-b" },
    });
    await flushGroupCommits();

    await launch();
    expect(cells().get("ws-a")).toEqual({ keys: ["ws-a", STORY, NOTES, PLAN], active: NOTES });
    expect(cells().get("ws-b")).toEqual({
      keys: [PLAN.replace("plan", "spec"), "ws-b"],
      active: "ws-b",
    });
  });

  it("leaves a terminal's tab to its session: it is never saved, so never doubled", async () => {
    await launch();
    setCells({ "ws-a": { keys: ["ws-a", AGENT, STORY, SHELL], active: AGENT } });
    await flushGroupCommits();
    expect(tabOps()).toEqual([
      { op: "tabs", leafId: "ws-a", tabs: ["ws-a", STORY], active: "ws-a" },
    ]);

    await launch();
    expect(cells().get("ws-a")).toEqual({ keys: ["ws-a", STORY], active: "ws-a" });
  });

  it("puts back a saved tab another tile shows as its own tile once, in that tile", async () => {
    store.tree = { ...TREE, children: [leaf("ws-a"), leaf(NOTES)] };
    store.tabs.set("ws-a", { tabs: ["ws-a", NOTES, STORY], active: NOTES });
    await launch();
    expect(cells().get("ws-a")).toEqual({ keys: ["ws-a", STORY], active: "ws-a" });
    expect(cells().has(NOTES)).toBe(false);
  });

  it("saves a tab change alone once it settles, the last change winning", async () => {
    await launch();
    vi.useFakeTimers();
    setCells({ "ws-a": { keys: ["ws-a", STORY, NOTES], active: STORY } });
    setCells({ "ws-a": { keys: ["ws-a", STORY, NOTES], active: NOTES } });
    expect(commands.groupCommit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(tabOps()).toEqual([
      { op: "tabs", leafId: "ws-a", tabs: ["ws-a", STORY, NOTES], active: NOTES },
    ]);
  });

  it("sends a tab moved to a tile of its own in the tree op's commit, so it is never in two", async () => {
    store.tabs.set("ws-a", { tabs: ["ws-a", STORY, NOTES], active: NOTES });
    await launch();
    commands.groupCommit.mockClear();
    setCells({ "ws-a": { keys: ["ws-a", STORY], active: STORY } });
    const split: KitOp = {
      op: "splitAt",
      targetLeafId: "ws-a",
      axis: "column",
      side: "after",
      leafId: NOTES,
    };
    const next = applyKitOp(TREE, split) as MosaicNode;
    saveLayout(FG, next, { gesture: "tile.resize" }, split);
    await flushGroupCommits();
    expect(commands.groupCommit.mock.calls[0][3]).toEqual([
      split,
      { op: "tabs", leafId: "ws-a", tabs: ["ws-a", STORY], active: STORY },
    ]);
    expect(store.tabs.get("ws-a")).toEqual({ tabs: ["ws-a", STORY], active: STORY });
  });

  it("clears a tile's tabs in the file when it is back to its one tab", async () => {
    store.tabs.set("ws-a", { tabs: ["ws-a", STORY], active: STORY });
    await launch();
    setCells({ "ws-a": { keys: ["ws-a"], active: "ws-a" } });
    await flushGroupCommits();
    expect(tabOps()).toEqual([{ op: "tabs", leafId: "ws-a", tabs: [], active: "" }]);
    expect(store.tabs.has("ws-a")).toBe(false);
  });

  it("rebuilds a tree with its tiles' tabs, which a rebuild's closes would drop", async () => {
    store.tabs.set("ws-a", { tabs: ["ws-a", STORY], active: STORY });
    await launch();
    setCells({ "ws-a": { keys: ["ws-a", STORY], active: STORY } });
    saveLayout(FG, { ...TREE, children: [leaf("ws-b"), leaf("ws-a")] } as MosaicNode, {
      gesture: "tile.resize",
    });
    await flushGroupCommits();
    expect(store.tabs.get("ws-a")).toEqual({ tabs: ["ws-a", STORY], active: STORY });
  });
});
