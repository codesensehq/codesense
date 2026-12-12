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
  layoutFileRef,
  readLayout,
  reloadLayout,
  resetLayoutClientForTests,
  saveLayout,
  type LayoutSlices,
  type LayoutTarget,
} from "./layout-store-client";
import {
  cellsOfTeam,
  restoredTerminalKeys,
  setTerminalSessionCheck,
  useTileCellTabs,
} from "./tile-cell-tabs";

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

/** A group file in the store: its tree, each leaf's tabs and its rev, changed only by ops. */
interface FakeFile {
  rev: number;
  tree: unknown;
  tabs: Map<string, { tabs: string[]; active: string }>;
}

/** The team's flat foreground file; `files` holds any other, by id. */
const store = vi.hoisted(() => ({
  rev: 0,
  tree: null as unknown,
  tabs: new Map<string, { tabs: string[]; active: string }>(),
}));
const files = new Map<string, FakeFile>();
let flatId = "";
const fileOf = (id: string): FakeFile => {
  if (id === flatId) return store;
  let f = files.get(id);
  if (!f) files.set(id, (f = { rev: 0, tree: null, tabs: new Map() }));
  return f;
};

/** The head as the file holds it: each tabbed leaf with its tabs. */
function head(_org: string, file: { id: string }) {
  const f = fileOf(file.id);
  const withTabs = (node: Record<string, unknown>): Record<string, unknown> => {
    if (Array.isArray(node.children)) {
      return { ...node, children: node.children.map((c) => withTabs(c)) };
    }
    const tabs = f.tabs.get(node.id as string);
    return tabs ? { ...node, ...tabs } : node;
  };
  const tree = serializeMosaicNode(f.tree as MosaicNode | null);
  return { rev: f.rev, tree: tree && withTabs(tree as unknown as Record<string, unknown>) };
}

const leavesOf = (node: MosaicNode | null): string[] =>
  !node ? [] : node.kind === "leaf" ? [node.id] : node.children.flatMap(leavesOf);

/** `ops` run on `f` as the store runs them: tabs for a gone leaf do nothing, a closed leaf's go
 *  with it, and a tab another tile holds (as its own tile, or as a tab first) is dropped. False
 *  when an op can't run. */
function run(f: FakeFile, ops: KitOp[]): boolean {
  let tree = f.tree as MosaicNode | null;
  const tabs = new Map(f.tabs);
  for (const op of ops) {
    const next = applyKitOp(tree, op);
    if (next === KIT_OP_FAILED) return false;
    tree = next;
    const held = new Set(leavesOf(tree));
    if (op.op === "tabs" && held.has(op.leafId)) {
      if (op.tabs.length === 0) tabs.delete(op.leafId);
      else tabs.set(op.leafId, { tabs: op.tabs, active: op.active });
    }
    for (const leaf of [...tabs.keys()]) if (!held.has(leaf)) tabs.delete(leaf);
  }
  const leaves = leavesOf(tree);
  const claimed = new Set(leaves);
  for (const leaf of leaves) {
    const set = tabs.get(leaf);
    if (!set) continue;
    const kept = set.tabs.filter((tab) => tab === leaf || !claimed.has(tab));
    for (const tab of kept) claimed.add(tab);
    if (kept.length === set.tabs.length) continue;
    if (kept.length <= 1) tabs.delete(leaf);
    else tabs.set(leaf, { tabs: kept, active: kept.includes(set.active) ? set.active : leaf });
  }
  f.tree = tree;
  f.tabs = tabs;
  f.rev += 1;
  return true;
}

/** A window's commit: on the head's rev, or rebased onto a newer head when its ops still run
 *  there (a plain conflict when they don't); an op that can't run on its own base is refused. */
function commit(_org: string, file: { id: string }, base: number, ops: KitOp[]) {
  const f = fileOf(file.id);
  if (base !== f.rev) return run(f, ops) ? { rev: f.rev } : { conflict: { collided: false } };
  if (!run(f, ops)) throw new Error("an op can't run on the group");
  return { rev: f.rev };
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

beforeEach(async () => {
  store.rev = 1;
  store.tree = TREE;
  store.tabs = new Map();
  files.clear();
  flatId = (await layoutFileRef(FG)).file.id;
  commands.groupRead
    .mockReset()
    .mockImplementation(async (...args: unknown[]) => head(...(args as Parameters<typeof head>)));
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

  it("keeps an agent's tab and a live terminal's, never a bare id no session has", async () => {
    setTerminalSessionCheck((id) => id === SHELL);
    await launch();
    setCells({ "ws-a": { keys: ["ws-a", AGENT, STORY, SHELL, "ws-gone"], active: AGENT } });
    await flushGroupCommits();
    expect(tabOps()).toEqual([
      { op: "tabs", leafId: "ws-a", tabs: ["ws-a", AGENT, STORY, SHELL], active: AGENT },
    ]);

    await launch();
    expect(cells().get("ws-a")).toEqual({ keys: ["ws-a", AGENT, STORY, SHELL], active: AGENT });
    expect([...restoredTerminalKeys].sort()).toEqual([AGENT, SHELL].sort());
    setTerminalSessionCheck(() => false);
    restoredTerminalKeys.clear();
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

  it("keeps the person's swap when another writer closed a tile whose tabs ride with it", async () => {
    const three: MosaicNode = {
      ...TREE,
      children: [leaf("ws-a"), leaf("ws-b"), leaf("ws-c")],
      sizes: [30, 30, 40],
    };
    store.tree = three;
    await launch();
    // An agent closes ws-c; this window hasn't heard yet.
    run(store, [{ op: "close", leafId: "ws-c" }]);
    setCells({ "ws-c": { keys: ["ws-c", STORY], active: STORY } });
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-b" };
    saveLayout(FG, applyKitOp(three, swap) as MosaicNode, { gesture: "tile.resize" }, swap);
    await flushGroupCommits();
    expect(leavesOf(store.tree as MosaicNode)).toEqual(["ws-b", "ws-a"]);
    expect(store.tabs.has("ws-c")).toBe(false);
  });
});

describe("a window that never put a file's tabs back", () => {
  it("saves none over them: a satellite's flush and its rebuild keep the file's tabs", async () => {
    store.tabs.set("ws-a", { tabs: ["ws-a", STORY], active: STORY });
    // No launch: a satellite reads the file it shows, and its cells hold nothing.
    resetLayoutClientForTests();
    await readLayout(FG);
    await flushGroupCommits();
    expect(tabOps()).toEqual([]);

    saveLayout(FG, { ...TREE, children: [leaf("ws-b"), leaf("ws-a")] } as MosaicNode, {
      gesture: "tile.resize",
    });
    await flushGroupCommits();
    expect(leavesOf(store.tree as MosaicNode)).toEqual(["ws-b", "ws-a"]);
    expect(store.tabs.get("ws-a")).toEqual({ tabs: ["ws-a", STORY], active: STORY });
  });
});

describe("a tile in the flat foreground and a rail", () => {
  const RAIL: LayoutTarget = { kind: "foreground", teamKey: TEAM, railKey: "epic" };

  /** A launch that reads the team's flat foreground and its rail, whichever shows. */
  async function launchBoth() {
    resetLayoutClientForTests();
    useTileCellTabs.setState({ byTeam: {} });
    const s = state();
    s.foregroundLayoutByRail = { [TEAM]: { epic: { root: leaf("ws-a") } } } as never;
    await hydrateLayouts(s, (update) => Object.assign(s, update(s)));
  }

  it("saves a tab closed while grouped to both, so a relaunch keeps it closed, its active tab right", async () => {
    const railFile = fileOf((await layoutFileRef(RAIL)).file.id);
    railFile.rev = 1;
    railFile.tree = leaf("ws-a");
    for (const f of [store, railFile]) {
      f.tabs.set("ws-a", { tabs: ["ws-a", STORY, NOTES], active: NOTES });
    }
    await launchBoth();
    setCells({ "ws-a": { keys: ["ws-a", STORY], active: STORY } });
    await flushGroupCommits();
    for (const f of [store, railFile]) {
      expect(f.tabs.get("ws-a")).toEqual({ tabs: ["ws-a", STORY], active: STORY });
    }

    await launchBoth();
    expect(cells().get("ws-a")).toEqual({ keys: ["ws-a", STORY], active: STORY });
  });
});

describe("a file read before the launch", () => {
  it("has its tabs put back when the window next reads it, and saves them from then on", async () => {
    const rail: LayoutTarget = { kind: "foreground", teamKey: TEAM, railKey: "later" };
    const railFile = fileOf((await layoutFileRef(rail)).file.id);
    railFile.rev = 1;
    railFile.tree = leaf("ws-z");
    railFile.tabs.set("ws-z", { tabs: ["ws-z", PLAN], active: PLAN });
    resetLayoutClientForTests();
    useTileCellTabs.setState({ byTeam: {} });
    await readLayout(rail);
    const s = state();
    await hydrateLayouts(s, (update) => Object.assign(s, update(s)));
    expect(cells().has("ws-z")).toBe(false);

    await readLayout(rail);
    expect(cells().get("ws-z")).toEqual({ keys: ["ws-z", PLAN], active: PLAN });
    setCells({ "ws-z": { keys: ["ws-z", PLAN, NOTES], active: NOTES } });
    await flushGroupCommits();
    expect(railFile.tabs.get("ws-z")).toEqual({ tabs: ["ws-z", PLAN, NOTES], active: NOTES });
  });
});

describe("another writer's tab change to a tile", () => {
  it("is taken into the cells, so the next cell save keeps it rather than writing it back", async () => {
    store.tabs.set("ws-a", { tabs: ["ws-a", STORY, NOTES], active: STORY });
    await launch();
    vi.useFakeTimers();
    // The person opens a tab in ws-a, not saved yet.
    setCells({ "ws-a": { keys: ["ws-a", STORY, NOTES, PLAN], active: PLAN } });
    // An agent's commit lands first: ws-a drops the notes and gains the agent's tab.
    store.tabs.set("ws-a", { tabs: ["ws-a", STORY, AGENT], active: AGENT });
    store.rev += 1;
    await reloadLayout(FG);
    const ws = cells().get("ws-a")!;
    expect(ws.keys).toEqual(expect.arrayContaining(["ws-a", STORY, AGENT, PLAN]));
    expect(ws.keys).not.toContain(NOTES);

    // A cell change elsewhere saves the cells: the agent's change stays in the file.
    setCells({ "ws-b": { keys: ["ws-b", NOTES], active: NOTES } });
    await vi.advanceTimersByTimeAsync(300);
    await flushGroupCommits();
    expect(store.tabs.get("ws-a")?.tabs).toEqual(expect.arrayContaining([STORY, AGENT, PLAN]));
    expect(store.tabs.get("ws-a")?.tabs).not.toContain(NOTES);
  });
});

describe("a tab of a kind this build can't read", () => {
  it("is kept in the file through this build's tab saves, after the tile's own tabs", async () => {
    // A newer build saved a tab of a kind this one doesn't know.
    const NEWER = "future-kind:acme/thing";
    store.tabs.set("ws-a", { tabs: ["ws-a", NEWER, STORY], active: STORY });
    await launch();
    vi.useFakeTimers();
    // Any change of the team's cells saves its tiles' tabs.
    setCells({ "ws-b": { keys: ["ws-b", NOTES], active: NOTES } });
    await vi.advanceTimersByTimeAsync(300);
    await flushGroupCommits();
    expect(store.tabs.get("ws-a")?.tabs).toContain(NEWER);
    expect(store.tabs.get("ws-a")?.tabs).toContain(STORY);
  });
});

describe("a saved leaf whose workspaceId and id differ", () => {
  it("brings its tabs back on the tile the tree shows it as", async () => {
    // An older save named the leaf by `id`; a later build moved it to `workspaceId`, which wins.
    store.tree = TREE;
    commands.groupRead.mockImplementation(async () => ({
      rev: 1,
      tree: {
        kind: "split",
        axis: "row",
        sizes: [50, 50],
        children: [
          { kind: "leaf", id: "ws-old", workspaceId: "ws-a", tabs: ["ws-a", STORY], active: STORY },
          { kind: "leaf", id: "ws-b", workspaceId: "ws-b" },
        ],
      },
    }));
    await launch();
    expect(cells().get("ws-a")).toEqual({ keys: ["ws-a", STORY], active: STORY });
  });
});
