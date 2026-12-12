// SPDX-License-Identifier: MIT
import { readFileSync } from "fs";
import { resolve } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyKitOp, KIT_OP_FAILED } from "@/shared/tiling/apply-kit-op";
import type { KitOp } from "@/shared/tiling/kit-op";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";
import {
  leafPlace,
  nodeAt,
  parseMosaicNode,
  presetOfTree,
  serializeMosaicNode,
  setNodeSizes,
  type MosaicNode,
} from "@/shared/tiling/mosaic-tree";

const commands = vi.hoisted(() => ({
  groupRead: vi.fn(),
  groupCommit: vi.fn(),
}));
const flag = vi.hoisted(() => ({ on: true }));
/** The host's live hub, with only its native `watch`: a frame subscription would throw. Each
 *  watch is kept so a test can hand it a view. */
const hub = vi.hoisted(() => {
  type Watch = {
    topic: string;
    viewKey: string;
    callback: (snapshot: {
      topic: string;
      viewKey: string;
      rev: number;
      snapshot: unknown[];
    }) => void;
    stopped: boolean;
  };
  const watches: Watch[] = [];
  const watch = vi.fn((topic: string, viewKey: string, callback: Watch["callback"]) => {
    const w: Watch = { topic, viewKey, callback, stopped: false };
    watches.push(w);
    return () => {
      w.stopped = true;
    };
  });
  return { watches, watch };
});

vi.mock("@/tauri/commands", () => commands);
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(flag.on) }));
vi.mock("@/features/dashboard/lib/live-hub", () => ({ liveHub: { watch: hub.watch } }));
/** The context index listener the client makes, so a test can say the index changed. */
const index = vi.hoisted(() => ({
  changed: [] as Array<(event: { payload: unknown }) => void>,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: (
    _event: string,
    _scope: string,
    handler: (event: { payload: unknown }) => void,
  ) => {
    index.changed.push(handler);
    return Promise.resolve(() => {});
  },
}));
const log = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@/shared/lib/logger", () => ({
  logger: { warn: log.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  buildOps,
  closedOf,
  flushGroupCommits,
  heldElsewhere,
  hydrateLayouts,
  layoutFileRef,
  readLayout,
  releaseLayout,
  resetLayoutClientForTests,
  savedRoot,
  saveLayout,
  whenPlaced,
  workspaceTreeOfHead,
  type LayoutSlices,
  type LayoutTarget,
} from "./layout-store-client";
import { notFoundOf } from "./not-found-store";
import {
  STALE_LEAF_COUNT,
  staleForegroundLayout,
} from "../../../tests/fixtures/legacy-launch-layouts";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const leafIds = (node: MosaicNode): string[] =>
  node.kind === "leaf" ? [node.id] : node.children.flatMap(leafIds);
/** Saves for a registered gesture; the cause's own checks are the cases under "a layout save's cause". */
const save = (target: LayoutTarget, next: MosaicNode | null, op?: KitOp) =>
  saveLayout(target, next, { gesture: "tile.resize" }, op);

const split = (
  axis: "row" | "column",
  children: MosaicNode[],
  sizes = children.map(() => 100 / children.length),
): MosaicNode => ({ kind: "split", axis, children, sizes });

const TEAM = "acme:app";
const FG: LayoutTarget = { kind: "foreground", teamKey: TEAM, railKey: null };
const GRID: LayoutTarget = { kind: "tabGrid", workspaceKey: `${TEAM}|ws-1` };
const TREE = split("row", [leaf("ws-a"), split("column", [leaf("ws-b"), leaf("ws-c")])], [40, 60]);

/** A tree of twelve tiles: three rows of four. */
const TWELVE = split(
  "column",
  [0, 1, 2].map((r) =>
    split(
      "row",
      [0, 1, 2, 3].map((c) => leaf(`ws-${r}-${c}`)),
    ),
  ),
);

function applyAll(root: MosaicNode | null, ops: KitOp[]): MosaicNode | null {
  let at = root;
  for (const op of ops) {
    const next = applyKitOp(at, op);
    if (next === KIT_OP_FAILED) throw new Error(`${op.op} failed`);
    at = next;
  }
  return at;
}

const saved = (root: MosaicNode | null) => JSON.stringify(serializeMosaicNode(root));
const wire = (root: MosaicNode | null) => serializeMosaicNode(root);
const commitOps = (call: number) => commands.groupCommit.mock.calls[call][3] as KitOp[];

/** Lets the client's queued steps run. */
async function settle() {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function emptyState(): LayoutSlices {
  return {
    workspaces: { [TEAM]: [] },
    foregroundLayout: {},
    foregroundLayoutByRail: {},
    tabGridLayout: {},
    workspaceTileLayout: {},
  } as unknown as LayoutSlices;
}

beforeEach(() => {
  flag.on = true;
  resetLayoutClientForTests();
  index.changed.length = 0;
  hub.watches.length = 0;
  hub.watch.mockClear();
  log.warn.mockClear();
  commands.groupRead.mockReset().mockResolvedValue({ rev: 3, tree: wire(TREE) });
  let rev = 3;
  commands.groupCommit.mockReset().mockImplementation(async () => ({ rev: ++rev }));
});

afterEach(async () => {
  await flushGroupCommits();
  vi.useRealTimers();
});

describe("the group file a layout lives in", () => {
  it("names the file both sides name, from the one shared table", async () => {
    const rows = JSON.parse(
      readFileSync(resolve(__dirname, "../../../tests/fixtures/group-file-ids.json"), "utf8"),
    ) as { target: LayoutTarget; org: string; file: unknown }[];
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) {
      expect(await layoutFileRef(row.target)).toEqual({ org: row.org, file: row.file });
    }
  });

  it("keeps a flat layout and the ungrouped rail in two files", async () => {
    const flat = await layoutFileRef(FG);
    const ungrouped = await layoutFileRef({ ...FG, railKey: "" });
    expect(flat.file.id).toMatch(/^fg-[0-9a-f]{32}$/);
    expect(flat.file.id).not.toBe(ungrouped.file.id);
  });
});

describe("a workspace's own tree", () => {
  const OWN: LayoutTarget = { kind: "workspace", workspaceKey: `${TEAM}|ws-b` };

  it("lives in a file of its own, apart from the foreground's and the tab grid's", async () => {
    const own = await layoutFileRef(OWN);
    expect(own.file.id).toMatch(/^wt-[0-9a-f]{32}$/);
    expect(own.file.id).not.toBe((await layoutFileRef(FG)).file.id);
    expect(own.file.id).not.toBe(
      (await layoutFileRef({ ...GRID, workspaceKey: OWN.workspaceKey })).file.id,
    );
    expect(own.file.id).not.toBe(
      (await layoutFileRef({ ...OWN, workspaceKey: `${TEAM}|ws-c` })).file.id,
    );
  });

  it("is taken from a head only with its own leaf, less the tiles another tree holds", () => {
    const head = split("row", [leaf("ws-b"), leaf("doc:x"), leaf("doc:y")], [40, 30, 30]);
    expect(workspaceTreeOfHead(null, "ws-b", new Set())).toBeNull();
    expect(workspaceTreeOfHead(head, "ws-c", new Set())).toBeNull();
    expect(workspaceTreeOfHead(head, "ws-b", new Set())).toBe(head);
    const kept = workspaceTreeOfHead(head, "ws-b", new Set(["doc:x", "ws-b"]));
    expect(saved(kept)).not.toContain("doc:x");
    expect(saved(kept)).toContain("doc:y");
    expect(saved(kept)).toContain("ws-b");
  });

  it("counts as held elsewhere what its team's foregrounds and other workspace trees hold", () => {
    const state = {
      ...emptyState(),
      foregroundLayout: { [TEAM]: { root: leaf("ws-a") } },
      foregroundLayoutByRail: { [TEAM]: { rail: { root: leaf("doc:rail") } } },
      workspaceTileLayout: {
        [OWN.workspaceKey]: leaf("doc:own"),
        [`${TEAM}|ws-c`]: leaf("doc:other"),
        ["acme:else|ws-c"]: leaf("doc:another-team"),
      },
    } as unknown as LayoutSlices;
    expect([...heldElsewhere(state, OWN.workspaceKey)].sort()).toEqual([
      "doc:other",
      "doc:rail",
      "ws-a",
    ]);
  });
});

describe("the ops that build a tree", () => {
  it("build every tree the kit holds, sizes included", () => {
    for (const tree of [
      leaf("ws-a"),
      TREE,
      TWELVE,
      split("row", [leaf("x"), leaf("y")], [25, 75]),
    ]) {
      expect(saved(applyAll(null, buildOps(tree)))).toBe(saved(tree));
    }
    expect(buildOps(null)).toEqual([]);
  });
});

describe("saving a layout", () => {
  it("sends only group_commit, with the gesture's op on the rev it read", async () => {
    const next = applyAll(TREE, [{ op: "swap", a: "ws-a", b: "ws-c" }]);
    save(FG, next, { op: "swap", a: "ws-a", b: "ws-c" });
    await flushGroupCommits();
    expect(commands.groupRead).toHaveBeenCalledTimes(1);
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    const [org, file, baseRev, ops] = commands.groupCommit.mock.calls[0];
    expect(org).toBe("acme");
    expect(file).toEqual((await layoutFileRef(FG)).file);
    expect(baseRev).toBe(3);
    expect(ops).toEqual([{ op: "swap", a: "ws-a", b: "ws-c" }]);
  });

  it("sends a close to the neighbour in a split of three as its one op, not a rebuild", async () => {
    const three = split("row", [leaf("ws-a"), leaf("ws-b"), leaf("ws-c")], [20, 30, 50]);
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(three) });
    const close: KitOp = { op: "closeToNeighbour", leafId: "ws-b" };
    const next = split("row", [leaf("ws-a"), leaf("ws-c")], [50, 50]);
    save(FG, next, close);
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(commitOps(0)).toEqual([close]);
  });

  it("saves a gesture that folds a tile into another's tabs, or moves its last tab out, as rebuilt", async () => {
    // These remove a leaf with no close of their own: a guard on saves must never refuse them.
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(TREE) });
    save(FG, TREE);
    await flushGroupCommits();
    const joined = split("row", [leaf("ws-a"), leaf("ws-b")], [40, 60]);
    saveLayout(FG, joined, { gesture: "tile.dragJoin" });
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(saved(applyAll(TREE, commitOps(0)))).toBe(saved(joined));
    saveLayout(FG, leaf("ws-a"), { gesture: "tile.moveTo" });
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(2);
  });

  it("builds a layout with no group file yet from nothing", async () => {
    commands.groupRead.mockResolvedValue(null);
    commands.groupCommit.mockResolvedValue({ rev: 1 });
    save(FG, TREE, { op: "close", leafId: "ws-d" });
    await flushGroupCommits();
    const [, , baseRev, ops] = commands.groupCommit.mock.calls[0];
    expect(baseRev).toBe(0);
    expect(saved(applyAll(null, ops))).toBe(saved(TREE));
  });

  it("sends nothing for a layout the file already holds", async () => {
    save(FG, TREE);
    await flushGroupCommits();
    expect(commands.groupCommit).not.toHaveBeenCalled();
  });

  it("with the tiles flag off, reads and writes no group file", async () => {
    flag.on = false;
    save(FG, applyAll(TREE, [{ op: "close", leafId: "ws-a" }]), {
      op: "close",
      leafId: "ws-a",
    });
    const state = emptyState();
    const set = vi.fn();
    await hydrateLayouts(state, set);
    await flushGroupCommits();
    expect(commands.groupRead).not.toHaveBeenCalled();
    expect(commands.groupCommit).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
    expect(hub.watch).not.toHaveBeenCalled();
  });
});

describe("the closed list", () => {
  const entry = (tileKey: string): ClosedEntry => ({
    kind: "tile",
    tileKey,
    tabs: [tileKey],
    active: tileKey,
    place: null,
  });
  const close = (id: string): KitOp => ({ op: "closeToNeighbour", leafId: id });

  it("reads what the head holds, leaving out an entry the window can't read", async () => {
    commands.groupRead.mockResolvedValue({
      rev: 3,
      tree: wire(TREE),
      closed: [entry("ws-d"), { kind: "tile", tileKey: "ws-e" }],
    });
    save(FG, TREE);
    await flushGroupCommits();
    expect(closedOf(FG)).toEqual([entry("ws-d")]);
  });

  it("sends a close's remember after its tree op, and shows it before the reply", async () => {
    save(FG, TREE);
    await flushGroupCommits();
    const next = applyAll(TREE, [close("ws-a")]);
    const remember: KitOp = { op: "remember", entry: entry("ws-a") };
    saveLayout(FG, next, { gesture: "tile.closeKey" }, close("ws-a"), [remember]);
    expect(closedOf(FG)).toEqual([entry("ws-a")]);
    await flushGroupCommits();
    expect(commitOps(0)).toEqual([close("ws-a"), remember]);
    expect(closedOf(FG)).toEqual([entry("ws-a")]);
  });

  it("sends closed-list ops alone when the tree is unchanged", async () => {
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(TREE), closed: [entry("ws-d")] });
    save(FG, TREE);
    await flushGroupCommits();
    const forget: KitOp = { op: "forget", entry: entry("ws-d") };
    saveLayout(FG, TREE, { gesture: "tile.reopen" }, undefined, [forget]);
    expect(closedOf(FG)).toEqual([]);
    await flushGroupCommits();
    expect(commitOps(0)).toEqual([forget]);
    expect(closedOf(FG)).toEqual([]);
  });

  it("says what became of a reopen: placed as sent, replayed on a newer head, or dropped", async () => {
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(TREE), closed: [] });
    save(FG, TREE);
    await flushGroupCommits();
    const head = split("row", [leaf("ws-c"), leaf("ws-a"), leaf("ws-b")]);
    const reopenOf = (id: string): KitOp => ({ op: "reopen", entry: entry(id), leafId: id });
    const outcomes = [];
    // Each reply, and the head a conflict reloads.
    for (const [replies, headRev] of [
      [[{ rev: 4 }], 4],
      [[{ conflict: { currentRevision: 7 } }, { rev: 8 }], 7],
      [[{ conflict: { currentRevision: 9, collided: ["ws-d"] } }], 9],
    ] as const) {
      for (const reply of replies) commands.groupCommit.mockResolvedValueOnce(reply);
      commands.groupRead.mockResolvedValue({ rev: headRev, tree: wire(head), closed: [] });
      const reopen = reopenOf("ws-d");
      saveLayout(FG, TREE, { gesture: "tile.reopen" }, undefined, [reopen]);
      outcomes.push(await whenPlaced(reopen));
    }
    expect(outcomes).toEqual(["placed", "replayed", "dropped"]);
    expect(commands.groupCommit.mock.calls.map((call) => call[2])).toEqual([3, 4, 7, 8]);
    // An op no save sent has nothing to say.
    expect(whenPlaced(reopenOf("ws-e"))).toBeUndefined();
  });

  it("a reopen the head can't replay is rebuilt and still forgets its entry", async () => {
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(TREE), closed: [entry("ws-b")] });
    save(FG, TREE);
    await flushGroupCommits();
    // The tile is open already, so the reopen can't apply and the tree is rebuilt.
    const reopen: KitOp = { op: "reopen", entry: entry("ws-b"), leafId: "ws-b" };
    const next = split("row", [leaf("ws-a"), leaf("ws-b")]);
    saveLayout(FG, next, { gesture: "tile.reopen" }, reopen);
    await flushGroupCommits();
    expect(commitOps(0).at(-1)).toEqual({ op: "forget", entry: entry("ws-b") });
    expect(saved(applyAll(TREE, commitOps(0).slice(0, -1)))).toBe(saved(next));
    expect(closedOf(FG)).toEqual([]);
    // The rebuilt tree is the one shown, placed as sent.
    expect(await whenPlaced(reopen)).toBe("placed");
  });

  it("a reopen whose commit throws is dropped, and its entry stays on the head's list", async () => {
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(TREE), closed: [entry("ws-d")] });
    save(FG, TREE);
    await flushGroupCommits();
    commands.groupCommit.mockRejectedValueOnce(new Error("disk full"));
    const reopen: KitOp = { op: "reopen", entry: entry("ws-d"), leafId: "ws-d" };
    saveLayout(FG, TREE, { gesture: "tile.reopen" }, undefined, [reopen]);
    expect(await whenPlaced(reopen)).toBe("dropped");
    expect(closedOf(FG)).toEqual([entry("ws-d")]);
  });

  it("is empty for a file not read yet", () => {
    expect(closedOf(GRID)).toEqual([]);
  });

  it("drops a close it shows once the flag turns tiles off and nothing is sent", async () => {
    save(FG, TREE);
    await flushGroupCommits();
    flag.on = false;
    const remember: KitOp = { op: "remember", entry: entry("ws-a") };
    saveLayout(FG, TREE, { gesture: "tile.closeKey" }, undefined, [remember]);
    expect(closedOf(FG)).toEqual([entry("ws-a")]);
    await flushGroupCommits();
    expect(commands.groupCommit).not.toHaveBeenCalled();
    expect(closedOf(FG)).toEqual([]);
  });
});

describe("a drag of resize steps", () => {
  /** Reads the files holding `tree` first: their ids are a digest, which no fake timer
   *  advances. */
  async function readFirst(tree: MosaicNode) {
    vi.useRealTimers();
    resetLayoutClientForTests();
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(tree) });
    const state = {
      ...emptyState(),
      tabGridLayout: { [`${TEAM}|ws-1`]: { preset: "grid", root: tree } },
    } as unknown as LayoutSlices;
    await hydrateLayouts(state, () => {});
    commands.groupRead.mockClear();
    vi.useFakeTimers();
  }

  beforeEach(() => readFirst(TREE));

  /** `steps` resizes of the split at `path`, each saved as the drag sends it. */
  function drag(target: LayoutTarget, tree: MosaicNode, path: number[], steps: number) {
    let at = tree;
    for (let i = 1; i <= steps; i++) {
      const sizes = path.length === 0 && tree === TWELVE ? [30 + i, 30, 40 - i] : [40 + i, 60 - i];
      at = setNodeSizes(at, path, sizes);
      save(target, at, { op: "resize", path, sizes });
    }
    return at;
  }

  it("sends one group_commit per 100 ms window, the last sizes winning", async () => {
    drag(FG, TREE, [], 12);
    await settle();
    expect(commands.groupCommit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(commitOps(0)).toEqual([{ op: "resize", path: [], sizes: [52, 48] }]);
    drag(FG, setNodeSizes(TREE, [], [52, 48]), [], 3);
    await vi.advanceTimersByTimeAsync(100);
    expect(commands.groupCommit).toHaveBeenCalledTimes(2);
    expect(commitOps(1)).toEqual([{ op: "resize", path: [], sizes: [43, 57] }]);
  });

  it("on a twelve-tile tree, one group_commit per window", async () => {
    await readFirst(TWELVE);
    drag(FG, TWELVE, [], 30);
    await vi.advanceTimersByTimeAsync(100);
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(commitOps(0)).toEqual([{ op: "resize", path: [], sizes: [60, 30, 10] }]);
  });

  it("flushGroupCommits sends the pending commit at once and resolves after the reply", async () => {
    let answer: (reply: unknown) => void = () => {};
    commands.groupCommit.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    drag(GRID, TREE, [1], 5);
    await settle();
    let done = false;
    const flushed = flushGroupCommits(GRID).then(() => (done = true));
    await settle();
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(commitOps(0)).toEqual([{ op: "resize", path: [1], sizes: [45, 55] }]);
    expect(done).toBe(false);
    answer({ rev: 4 });
    await flushed;
    expect(done).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
  });

  it("flushGroupCommits with a conflict resolves after the reload and the replay", async () => {
    commands.groupCommit
      .mockResolvedValueOnce({ conflict: { currentRevision: 5 } })
      .mockResolvedValueOnce({ rev: 6 });
    drag(FG, TREE, [], 2);
    await settle();
    commands.groupRead.mockResolvedValue({ rev: 5, tree: wire(TREE) });
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(2);
    expect(commands.groupCommit.mock.calls[1][2]).toBe(5);
    expect(commitOps(1)).toEqual(commitOps(0));
  });

  it("flushGroupCommits with nothing pending resolves with no call", async () => {
    await flushGroupCommits();
    expect(commands.groupRead).not.toHaveBeenCalled();
    expect(commands.groupCommit).not.toHaveBeenCalled();
  });
});

describe("a conflict", () => {
  async function hydrated() {
    const state = emptyState();
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    await hydrateLayouts(state, set);
    set.mockClear();
    return { state, set };
  }

  it("without collided keys reloads the head and replays the op on it", async () => {
    const { state } = await hydrated();
    const head = split("row", [
      leaf("ws-a"),
      split("column", [leaf("ws-b"), leaf("ws-c")]),
      leaf("ws-d"),
    ]);
    commands.groupCommit
      .mockResolvedValueOnce({ conflict: { currentRevision: 7 } })
      .mockResolvedValueOnce({ rev: 8 });
    commands.groupRead.mockResolvedValue({ rev: 7, tree: wire(head) });
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-b" };
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(2);
    expect(commands.groupCommit.mock.calls[1][2]).toBe(7);
    expect(commitOps(1)).toEqual([swap]);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(applyAll(head, [swap])));
  });

  it("with collided keys reloads the head and drops the op: no second group_commit", async () => {
    const { state } = await hydrated();
    const head = split("row", [leaf("ws-c"), leaf("ws-a")]);
    commands.groupCommit.mockResolvedValueOnce({
      conflict: { currentRevision: 9, collided: ["ws-c"] },
    });
    commands.groupRead.mockResolvedValue({ rev: 9, tree: wire(head) });
    const close: KitOp = { op: "close", leafId: "ws-c" };
    save(FG, applyAll(TREE, [close]), close);
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(head));
  });

  it("a commit that throws re-reads the head and shows it, and the next save builds on it", async () => {
    const { state } = await hydrated();
    const head = split("row", [leaf("ws-c"), leaf("ws-a"), leaf("ws-b")]);
    commands.groupCommit.mockRejectedValueOnce(new Error("disk full"));
    commands.groupRead.mockResolvedValue({ rev: 5, tree: wire(head) });
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    expect(commands.groupRead).toHaveBeenCalledTimes(2);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(head));
    expect(log.warn).toHaveBeenCalledTimes(1);

    commands.groupCommit.mockResolvedValueOnce({ rev: 6 });
    const close: KitOp = { op: "close", leafId: "ws-b" };
    save(FG, applyAll(head, [close]), close);
    await flushGroupCommits();
    expect(commands.groupCommit.mock.calls[1][2]).toBe(5);
    expect(commitOps(1)).toEqual([close]);
  });

  it("a replay that conflicts again is replayed on each newer head", async () => {
    const { state } = await hydrated();
    const at7 = split("row", [leaf("ws-a"), leaf("ws-b"), leaf("ws-c")]);
    const at8 = split("row", [leaf("ws-b"), leaf("ws-a"), leaf("ws-c")]);
    commands.groupCommit
      .mockResolvedValueOnce({ conflict: { currentRevision: 7 } })
      .mockResolvedValueOnce({ conflict: { currentRevision: 8 } })
      .mockResolvedValueOnce({ rev: 9 });
    commands.groupRead
      .mockResolvedValueOnce({ rev: 7, tree: wire(at7) })
      .mockResolvedValueOnce({ rev: 8, tree: wire(at8) });
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(3);
    expect(commands.groupCommit.mock.calls.map((c) => c[2])).toEqual([3, 7, 8]);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(applyAll(at8, [swap])));
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("past three replays, shows the head and logs the gesture it dropped", async () => {
    const { state } = await hydrated();
    const head = split("row", [leaf("ws-b"), leaf("ws-a"), leaf("ws-c")]);
    let rev = 3;
    commands.groupCommit.mockImplementation(async () => ({
      conflict: { currentRevision: ++rev },
    }));
    commands.groupRead.mockImplementation(async () => ({ rev, tree: wire(head) }));
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(4);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(head));
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it("a reply past the next rev re-reads the head and shows it", async () => {
    const { state } = await hydrated();
    const head = split("row", [leaf("ws-c"), leaf("ws-a"), leaf("ws-b")]);
    commands.groupCommit.mockResolvedValueOnce({ rev: 6 });
    commands.groupRead.mockResolvedValue({ rev: 6, tree: wire(head) });
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(head));
  });
});

describe("hydrating", () => {
  it("seeds each layout that has a group file with its tree", async () => {
    commands.groupRead.mockImplementation(async (_org: string, file: { owner: string }) =>
      file.owner === "group" ? { rev: 3, tree: wire(TREE) } : null,
    );
    const state = {
      ...emptyState(),
      foregroundLayoutByRail: {
        [TEAM]: { "": { sizes: [], direction: "row", preset: "rows", root: null } },
      },
      tabGridLayout: { [`${TEAM}|ws-1`]: { preset: "grid", root: TREE } },
    } as unknown as LayoutSlices;
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    await hydrateLayouts(state, set);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(TREE));
    expect(state.foregroundLayout[TEAM].preset).toBe("custom");
    expect(saved(state.foregroundLayoutByRail[TEAM][""].root)).toBe(saved(TREE));
    // The tab grid has no group file, so what app-state restored for it is dropped.
    expect(state.tabGridLayout[`${TEAM}|ws-1`]).toBeUndefined();
  });
  it("stores the preset its file's tree is laid out as, never a blanket custom", async () => {
    const even = split("row", [leaf("ws-a"), leaf("ws-b")]);
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(even) });
    const state = {
      ...emptyState(),
      foregroundLayout: { [TEAM]: { sizes: [], direction: "row", preset: "rows", root: null } },
    } as unknown as LayoutSlices;
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    await hydrateLayouts(state, set);
    expect(state.foregroundLayout[TEAM].preset).toBe(presetOfTree(even));
    expect(state.foregroundLayout[TEAM].preset).not.toBe("custom");
  });

  it("drops a save asked for while the files are read: it carries the launch's stale tree", async () => {
    const stale = split("row", [leaf("ws-old-1"), leaf("ws-old-2")]);
    let read!: () => void;
    const reading = new Promise<void>((resolve) => (read = resolve));
    commands.groupRead.mockImplementation(async () => {
      await reading;
      return { rev: 3, tree: wire(TREE) };
    });
    const state = {
      ...emptyState(),
      foregroundLayout: { [TEAM]: { sizes: [], direction: "row", preset: "rows", root: stale } },
    } as unknown as LayoutSlices;
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    const hydrated = hydrateLayouts(state, set);
    // A landing or a click before the file shows saves what the store holds: app-state's tree.
    save(FG, stale);
    read();
    await hydrated;
    await flushGroupCommits();
    expect(commands.groupCommit).not.toHaveBeenCalled();
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(TREE));

    // Once the file shows, saves go through as ever.
    const next = applyAll(TREE, [{ op: "swap", a: "ws-a", b: "ws-c" }]);
    save(FG, next, { op: "swap", a: "ws-a", b: "ws-c" });
    await flushGroupCommits();
    expect(commands.groupCommit).toHaveBeenCalledTimes(1);
    expect(commitOps(0)).toEqual([{ op: "swap", a: "ws-a", b: "ws-c" }]);
  });
});

describe("hydrating with a file that can't be read", () => {
  it("reads every other file, and saves nothing over the one it couldn't read", async () => {
    // app-state.json's tree for the foreground, older than its group file.
    const stale = split("row", [leaf("ws-old-1"), leaf("ws-old-2")]);
    commands.groupRead
      .mockRejectedValueOnce(new Error("the store can't read this file"))
      .mockResolvedValue({ rev: 3, tree: wire(TREE) });
    const state = {
      ...emptyState(),
      foregroundLayout: { [TEAM]: { sizes: [], direction: "row", preset: "rows", root: stale } },
      foregroundLayoutByRail: {
        [TEAM]: { "": { sizes: [], direction: "row", preset: "rows", root: null } },
      },
    } as unknown as LayoutSlices;
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    await hydrateLayouts(state, set);
    // The file after the one that failed still shows.
    expect(saved(state.foregroundLayoutByRail[TEAM][""].root)).toBe(saved(TREE));

    // A gesture on the unread foreground is drawn from app-state's stale tree: it writes nothing,
    // and the file, read now, shows in its place.
    save(FG, split("row", [leaf("ws-old-1"), leaf("ws-old-2"), leaf("ws-new")]));
    await flushGroupCommits();
    expect(commands.groupCommit).not.toHaveBeenCalled();
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(TREE));

    // From then on its saves go through as ever.
    const next = applyAll(TREE, [{ op: "swap", a: "ws-a", b: "ws-c" }]);
    save(FG, next, { op: "swap", a: "ws-a", b: "ws-c" });
    await flushGroupCommits();
    expect(commitOps(0)).toEqual([{ op: "swap", a: "ws-a", b: "ws-c" }]);
  });
});

describe("hydrating a file whose tree this build can't read", () => {
  it("seeds no tile over it and saves nothing over it", async () => {
    // A newer build's node kind under a split this build reads.
    const newer = {
      kind: "split",
      axis: "row",
      sizes: [50, 50],
      children: [
        { kind: "leaf", id: "ws-a" },
        { kind: "stack", children: [] },
      ],
    };
    commands.groupRead.mockResolvedValue({ rev: 3, tree: newer });
    const state = {
      ...emptyState(),
      workspaces: { [TEAM]: [{ id: "ws-a" }] },
      activeWorkspace: { [TEAM]: "ws-a" },
    } as unknown as LayoutSlices;
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    await hydrateLayouts(state, set);
    await flushGroupCommits();
    // A file with no tree would start as one tile, saved; this one holds a tree.
    expect(commands.groupCommit).not.toHaveBeenCalled();

    save(FG, split("row", [leaf("ws-a"), leaf("ws-b")]));
    await flushGroupCommits();
    expect(commands.groupCommit).not.toHaveBeenCalled();
  });
});

describe("a workspace layout the window lets go of", () => {
  const WT: LayoutTarget = { kind: "workspace", workspaceKey: `${TEAM}|ws-1` };
  const fileWatch = () => hub.watches.find((w) => w.topic === "group");

  it("stops hearing its file and forgets its head; the next read reads the file again", async () => {
    await readLayout(WT);
    expect(fileWatch()?.stopped).toBe(false);
    const reads = commands.groupRead.mock.calls.length;
    await releaseLayout(WT, () => true);
    expect(fileWatch()?.stopped).toBe(true);
    await readLayout(WT);
    expect(commands.groupRead.mock.calls.length).toBe(reads + 1);
    // Nothing is written: the file stays as it is.
    expect(commands.groupCommit).not.toHaveBeenCalled();
  });

  it("keeps it while an area shows the workspace again", async () => {
    await readLayout(WT);
    await releaseLayout(WT, () => false);
    expect(fileWatch()?.stopped).toBe(false);
  });
});

describe("one tree whichever way the flag goes", () => {
  const fixture = JSON.parse(
    readFileSync(resolve(__dirname, "../../../tests/fixtures/group-file-v2.json"), "utf8"),
  ) as { root: unknown };
  const tree = parseMosaicNode(fixture.root)!;
  /** `app-state.json`'s viewer section as a flag-off build saved it. */
  const appState = {
    terminalTabGridSizes: { [GRID.workspaceKey]: { preset: "grid", root: fixture.root } },
  };
  const stateWith = (root: MosaicNode) =>
    ({
      ...emptyState(),
      tabGridLayout: { [GRID.workspaceKey]: { preset: "grid", root } },
    }) as unknown as LayoutSlices;

  it("a flag-on write, a flag-off launch and a flag-on launch load the same tree", async () => {
    // A flag-on launch with no group file yet: the first save writes the tree.
    commands.groupRead.mockResolvedValue(null);
    let written: MosaicNode | null = null;
    commands.groupCommit.mockImplementation(async (_org, _file, baseRev: number, ops: KitOp[]) => {
      written = applyAll(null, ops);
      return { rev: baseRev + 1 };
    });
    await hydrateLayouts(stateWith(tree), () => {}, appState);
    save(GRID, tree);
    await flushGroupCommits();
    expect(saved(written)).toBe(saved(tree));
    // `app-state.json` keeps its launch root, byte for byte.
    const kept = savedRoot("tabGridLayout", GRID.workspaceKey, setNodeSizes(tree, [], [10, 90]));
    expect(JSON.stringify(kept)).toBe(JSON.stringify(fixture.root));

    // A flag-off launch reads that root from `app-state.json`.
    flag.on = false;
    resetLayoutClientForTests();
    const reads = commands.groupRead.mock.calls.length;
    const offState = stateWith(parseMosaicNode(kept)!);
    await hydrateLayouts(offState, () => {}, appState);
    expect(saved(offState.tabGridLayout[GRID.workspaceKey].root)).toBe(saved(tree));
    expect(commands.groupRead).toHaveBeenCalledTimes(reads);

    // A flag-on launch reads it from the group file.
    flag.on = true;
    resetLayoutClientForTests();
    commands.groupRead.mockResolvedValue({ rev: 1, tree: wire(written) });
    const onState = stateWith(setNodeSizes(tree, [], [10, 90]));
    await hydrateLayouts(onState, (update) => Object.assign(onState, update(onState)), appState);
    expect(saved(onState.tabGridLayout[GRID.workspaceKey].root)).toBe(saved(tree));
  });

  it("with the flag off, a persist saves the live root", async () => {
    flag.on = false;
    await hydrateLayouts(stateWith(tree), () => {}, appState);
    const live = setNodeSizes(tree, [], [10, 90]);
    expect(savedRoot("tabGridLayout", GRID.workspaceKey, live)).toEqual(serializeMosaicNode(live));
  });
});

/** Hands every live watch on `topic` and `viewKey` the view holding `rows`. */
async function deliver(topic: string, viewKey: string, rows: unknown[]) {
  const live = hub.watches.filter((w) => !w.stopped && w.topic === topic && w.viewKey === viewKey);
  expect(live).toHaveLength(1);
  live[0].callback({ topic, viewKey, rev: 1, snapshot: rows });
  await settle();
}

/** The `group` view's row for `fileId` holding `root` at `rev`, as the host publishes it. */
const groupRow = (fileId: string, rev: number, root: MosaicNode | null) => ({
  id: fileId,
  file: { version: 2, owner: "group", rev, root: wire(root) },
  dropped: [],
});

describe("a group delta", () => {
  const NEXT = setNodeSizes(TREE, [], [70, 30]);

  /** Hydrates FG and GRID into a store; returns it, its setter and FG's file id. */
  async function hydrated() {
    const state = {
      ...emptyState(),
      tabGridLayout: { [`${TEAM}|ws-1`]: { preset: "grid", root: TREE } },
    } as unknown as LayoutSlices;
    const set = vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );
    await hydrateLayouts(state, set);
    await settle();
    set.mockClear();
    return { state, set, fg: (await layoutFileRef(FG)).file.id };
  }

  it("subscribes the host once per shown file and once per org, the only subscriber", async () => {
    const { state, set } = await hydrated();
    await hydrateLayouts(state, set);
    save(FG, applyAll(TREE, [{ op: "swap", a: "ws-a", b: "ws-c" }]), {
      op: "swap",
      a: "ws-a",
      b: "ws-c",
    });
    await flushGroupCommits();
    const fg = (await layoutFileRef(FG)).file.id;
    const grid = (await layoutFileRef(GRID)).file.id;
    expect(hub.watches.map((w) => `${w.topic} ${w.viewKey}`).sort()).toEqual(
      [`group acme:${fg}`, `group acme:${grid}`, "groups acme"].sort(),
    );
  });

  it("from another writer reaches the shown layout, and the next commit builds on it", async () => {
    const { state, fg } = await hydrated();
    await deliver("group", `acme:${fg}`, [groupRow(fg, 4, NEXT)]);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(NEXT));
    commands.groupCommit.mockResolvedValue({ rev: 5 });
    save(FG, applyAll(NEXT, [{ op: "swap", a: "ws-a", b: "ws-c" }]), {
      op: "swap",
      a: "ws-a",
      b: "ws-c",
    });
    await flushGroupCommits();
    expect(commands.groupCommit.mock.calls[0][2]).toBe(4);
    expect(commands.groupRead).toHaveBeenCalledTimes(2);
  });

  it("from another writer keeps its new tile when a gesture made before it shows is saved after", async () => {
    const { fg } = await hydrated();
    // An agent adds a tile; the person's swap was made on the tree before it showed, and its save
    // runs after the agent's head (one lane): the rebuild must not close the tile it never saw.
    const AGENT_TILE = "agent:acme:app/builder";
    const withAgent = split("row", [TREE, leaf(AGENT_TILE)], [70, 30]);
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };
    const live = hub.watches.find((w) => !w.stopped && w.viewKey === `acme:${fg}`)!;
    live.callback({
      topic: "group",
      viewKey: `acme:${fg}`,
      rev: 1,
      snapshot: [groupRow(fg, 4, withAgent)],
    });
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    // The rebuild closes the head's leaves and builds the tree again: the agent's tile with it.
    const ops = commands.groupCommit.mock.calls.at(-1)?.[3] as KitOp[];
    const built = ops.filter((op) => op.op !== "close");
    expect(JSON.stringify(built)).toContain(AGENT_TILE);
  });

  it("from another writer that replaced a tile, keeps the new one in its place, not both", async () => {
    const { fg } = await hydrated();
    // Another writer put a moved doc in ws-c's place; the person's swap was made on the tree
    // before that, so it still holds ws-c.
    const MOVED = "doc:acme:core/moved.md";
    const replaced = split(
      "row",
      [leaf("ws-a"), split("column", [leaf("ws-b"), leaf(MOVED)])],
      [40, 60],
    );
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-b" };
    const live = hub.watches.find((w) => !w.stopped && w.viewKey === `acme:${fg}`)!;
    live.callback({
      topic: "group",
      viewKey: `acme:${fg}`,
      rev: 1,
      snapshot: [groupRow(fg, 4, replaced)],
    });
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    const ops = commands.groupCommit.mock.calls.at(-1)?.[3] as KitOp[];
    const built = JSON.stringify(ops.filter((op) => op.op !== "close"));
    expect(built).toContain(MOVED);
    expect(built).not.toContain('"ws-c"');
  });

  it("from another writer keeps its new tile beside the one it was beside, wherever a gesture moved it", async () => {
    const { fg } = await hydrated();
    // The agent's tile came in below ws-c; the person's swap (made before it showed) moved ws-c
    // to where ws-a was. The tile goes with ws-c, not into ws-c's old slot beside ws-a.
    const AGENT_TILE = "agent:acme:app/builder";
    const withAgent = split(
      "row",
      [leaf("ws-a"), split("column", [leaf("ws-b"), leaf("ws-c"), leaf(AGENT_TILE)])],
      [40, 60],
    );
    const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };
    const live = hub.watches.find((w) => !w.stopped && w.viewKey === `acme:${fg}`)!;
    live.callback({
      topic: "group",
      viewKey: `acme:${fg}`,
      rev: 1,
      snapshot: [groupRow(fg, 4, withAgent)],
    });
    save(FG, applyAll(TREE, [swap]), swap);
    await flushGroupCommits();
    const ops = commands.groupCommit.mock.calls.at(-1)?.[3] as KitOp[];
    const rebuilt = applyAll(
      null,
      ops.filter((op) => op.op === "place" || op.op === "splitAt" || op.op === "resize"),
    );
    const place = leafPlace(rebuilt, AGENT_TILE)!;
    const parent = nodeAt(rebuilt!, place.parent);
    expect(
      parent?.kind === "split" && parent.children.map((c) => c.kind === "leaf" && c.id),
    ).toContain("ws-c");
  });

  it("from another writer brings what closed there", async () => {
    const { fg } = await hydrated();
    const closed: ClosedEntry = {
      kind: "tile",
      tileKey: "ws-b",
      tabs: ["ws-b"],
      active: "ws-b",
      place: null,
    };
    const row = groupRow(fg, 4, NEXT);
    await deliver("group", `acme:${fg}`, [{ ...row, file: { ...row.file, closed: [closed] } }]);
    expect(closedOf(FG)).toEqual([closed]);
  });

  it("names a gone file from the head, and drops it once a row no longer does", async () => {
    const gone = { ref: "doc:acme:app/old.md", path: "app/old.md", match: "new/old.md" };
    // The foreground's file is read first; the tab grid's names nothing.
    commands.groupRead.mockResolvedValueOnce({ rev: 3, tree: wire(TREE), notFound: [gone] });
    const { fg } = await hydrated();
    expect(notFoundOf(gone.ref)).toEqual(gone);
    await deliver("group", `acme:${fg}`, [groupRow(fg, 4, NEXT)]);
    expect(notFoundOf(gone.ref)).toBeUndefined();
    await deliver("group", `acme:${fg}`, [{ ...groupRow(fg, 5, NEXT), notFound: [gone] }]);
    expect(notFoundOf(gone.ref)).toEqual(gone);
  });

  /** A tree holding a doc ref of org `acme`. */
  const DOCS = split("row", [leaf("doc:acme:app/old.md"), leaf("ws-b")]);

  /** Says the context index changed, as the host's event does. */
  function indexChanged(change: { orgs?: string[]; truncated?: boolean; allOrgs?: boolean }) {
    const payload = { generation: 1, paths: [], orgs: [], allOrgs: false, truncated: false };
    for (const handler of index.changed) handler({ payload: { ...payload, ...change } });
  }

  it("re-reads the files holding a changed org's doc refs once the index settles", async () => {
    const gone = { ref: "doc:acme:app/old.md", path: "app/old.md" };
    // The foreground's file is read first and holds a doc ref; the tab grid's holds none.
    commands.groupRead.mockResolvedValueOnce({ rev: 3, tree: wire(DOCS) });
    const { fg, set } = await hydrated();
    expect(index.changed).toHaveLength(1);
    vi.useFakeTimers();
    commands.groupRead
      .mockClear()
      .mockResolvedValue({ rev: 3, tree: wire(DOCS), notFound: [gone] });
    // Another org's change reads nothing.
    indexChanged({ orgs: ["beta"] });
    await vi.advanceTimersByTimeAsync(400);
    expect(commands.groupRead).not.toHaveBeenCalled();
    // A burst reads the one file with a doc ref of the org, once, after the last change.
    indexChanged({ orgs: ["acme"] });
    indexChanged({ orgs: ["acme"] });
    await vi.advanceTimersByTimeAsync(400);
    expect(commands.groupRead).toHaveBeenCalledTimes(1);
    expect(commands.groupRead.mock.calls[0][1].id).toBe(fg);
    expect(notFoundOf(gone.ref)).toEqual(gone);
    // A head at the rev the window holds changes no layout.
    expect(set).not.toHaveBeenCalled();
    // A restore names it no longer; a capped change list reads every file with a doc ref.
    commands.groupRead.mockClear().mockResolvedValue({ rev: 3, tree: wire(DOCS) });
    indexChanged({ truncated: true });
    await vi.advanceTimersByTimeAsync(400);
    expect(commands.groupRead).toHaveBeenCalledTimes(1);
    expect(notFoundOf(gone.ref)).toBeUndefined();
  });

  it("shows a newer head an index change reads", async () => {
    commands.groupRead.mockResolvedValueOnce({ rev: 3, tree: wire(DOCS) });
    const { set } = await hydrated();
    vi.useFakeTimers();
    commands.groupRead.mockResolvedValue({ rev: 9, tree: wire(NEXT) });
    indexChanged({ orgs: ["acme"] });
    await vi.advanceTimersByTimeAsync(400);
    expect(set).toHaveBeenCalled();
  });

  it("reads the other files when one re-read fails, and logs it as a read", async () => {
    const gone = { ref: "doc:acme:app/old.md", path: "app/old.md" };
    commands.groupRead.mockResolvedValue({ rev: 3, tree: wire(DOCS) });
    await hydrated();
    vi.useFakeTimers();
    commands.groupRead
      .mockReset()
      .mockRejectedValueOnce(new Error("the file can't be read"))
      .mockResolvedValue({ rev: 3, tree: wire(DOCS), notFound: [gone] });
    indexChanged({ orgs: ["acme"] });
    await vi.advanceTimersByTimeAsync(400);
    expect(commands.groupRead).toHaveBeenCalledTimes(2);
    expect(notFoundOf(gone.ref)).toEqual(gone);
    expect(log.warn).toHaveBeenCalledWith(
      "tiling",
      expect.stringMatching(/couldn't be read again/),
    );
  });

  it("at or below the rev the window holds changes nothing", async () => {
    const { set, fg } = await hydrated();
    await deliver("group", `acme:${fg}`, [groupRow(fg, 3, NEXT)]);
    expect(set).not.toHaveBeenCalled();
  });

  it("of the window's own commit re-reads nothing and leaves the store as it is", async () => {
    const { set, fg } = await hydrated();
    const next = applyAll(TREE, [{ op: "swap", a: "ws-a", b: "ws-c" }]);
    save(FG, next, { op: "swap", a: "ws-a", b: "ws-c" });
    await flushGroupCommits();
    await deliver("group", `acme:${fg}`, [groupRow(fg, 4, next)]);
    expect(set).not.toHaveBeenCalled();
    expect(commands.groupRead).toHaveBeenCalledTimes(2);
  });

  it("with the tree already shown leaves the store untouched", async () => {
    const { set, fg } = await hydrated();
    await deliver("group", `acme:${fg}`, [groupRow(fg, 4, TREE)]);
    expect(set).not.toHaveBeenCalled();
  });

  it("for one file leaves every other layout's slice as it was", async () => {
    const { state, fg } = await hydrated();
    const grid = state.tabGridLayout;
    await deliver("group", `acme:${fg}`, [groupRow(fg, 4, NEXT)]);
    expect(state.tabGridLayout).toBe(grid);
  });

  it("keeps a pending resize on top of the new head", async () => {
    vi.useFakeTimers();
    const { state, fg } = await hydrated();
    const step: KitOp = { op: "resize", path: [1], sizes: [20, 80] };
    save(FG, applyAll(TREE, [step]), step);
    await settle();
    await deliver("group", `acme:${fg}`, [groupRow(fg, 4, NEXT)]);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(applyAll(NEXT, [step])));
    await vi.advanceTimersByTimeAsync(100);
    await flushGroupCommits();
    expect(commands.groupCommit.mock.calls[0][2]).toBe(4);
    expect(commitOps(0)).toEqual([step]);
  });

  it("removing the file re-reads the head and shows it", async () => {
    const { state, fg } = await hydrated();
    commands.groupRead.mockResolvedValue(null);
    await deliver("group", `acme:${fg}`, []);
    expect(commands.groupRead).toHaveBeenCalledTimes(3);
    expect(state.foregroundLayout[TEAM].root).toBeNull();
  });

  it("a groups row past the window's rev re-reads the head and shows it", async () => {
    const { state, fg } = await hydrated();
    commands.groupRead.mockResolvedValue({ rev: 5, tree: wire(NEXT) });
    await deliver("groups", "acme", [{ id: fg, owner: "group", rev: 5 }]);
    expect(commands.groupRead).toHaveBeenCalledTimes(3);
    expect(saved(state.foregroundLayout[TEAM].root)).toBe(saved(NEXT));
  });

  it("a groups row at the window's rev re-reads nothing", async () => {
    const { set, fg } = await hydrated();
    await deliver("groups", "acme", [{ id: fg, owner: "group", rev: 3 }]);
    expect(commands.groupRead).toHaveBeenCalledTimes(2);
    expect(set).not.toHaveBeenCalled();
  });

  it("resetting the client stops every watch", async () => {
    await hydrated();
    resetLayoutClientForTests();
    expect(hub.watches.every((w) => w.stopped)).toBe(true);
  });
});

describe("a layout save's cause", () => {
  const next = applyAll(TREE, [{ op: "swap", a: "ws-a", b: "ws-c" }]);
  const swap: KitOp = { op: "swap", a: "ws-a", b: "ws-c" };

  it("throws in dev and tests with no cause, before anything is queued", async () => {
    expect(() => saveLayout(FG, next, undefined as never, swap)).toThrow(
      "A layout save has no registered cause: none",
    );
    await flushGroupCommits();
    expect(commands.groupRead).not.toHaveBeenCalled();
    expect(commands.groupCommit).not.toHaveBeenCalled();
  });

  it("throws in dev and tests with an unregistered gesture or system save", () => {
    for (const cause of [{ gesture: "tile.nope" }, { system: "rekey.nope" }, {}]) {
      expect(() => saveLayout(FG, next, cause as never, swap)).toThrow(
        "A layout save has no registered cause",
      );
    }
  });

  it("in release, logs a missing cause and still saves", async () => {
    vi.stubEnv("DEV", false);
    try {
      saveLayout(FG, next, { gesture: "tile.nope" } as never, swap);
    } finally {
      vi.unstubAllEnvs();
    }
    await flushGroupCommits();
    expect(log.warn).toHaveBeenCalledWith(
      "tiling",
      'A layout save has no registered cause: {"gesture":"tile.nope"}',
    );
    expect(commitOps(0)).toEqual([swap]);
  });

  it("saves for a registered gesture or system save, with the same ops", async () => {
    saveLayout(FG, next, { system: "rekey.team" }, swap);
    await flushGroupCommits();
    expect(log.warn).not.toHaveBeenCalled();
    expect(commitOps(0)).toEqual([swap]);
  });
});

describe("a launch with the tiles flag on and no group file", () => {
  const LIVE = "ws-live-01";
  const CROWDED = `${TEAM}|ws-crowded`;
  /** `app-state.json`'s viewer section as a long-used flag-off build left it. */
  const launch = {
    foregroundLayout: { [TEAM]: staleForegroundLayout([LIVE]) },
    terminalTabGridSizes: { [CROWDED]: { preset: "columns", root: wire(TWELVE) } },
  };
  /** The window's slices as the store restored them from `launch`. */
  function restored(active: string | null = LIVE): LayoutSlices {
    return {
      ...emptyState(),
      workspaces: {
        [TEAM]: [
          { id: LIVE, kind: "generic" },
          { id: "ws-crowded", kind: "generic" },
        ],
      },
      activeWorkspace: active ? { [TEAM]: active } : {},
      foregroundLayout: {
        [TEAM]: {
          ...staleForegroundLayout([LIVE]),
          root: parseMosaicNode(staleForegroundLayout([LIVE]).root),
        },
      },
      tabGridLayout: { [CROWDED]: { preset: "columns", root: TWELVE } },
    } as unknown as LayoutSlices;
  }
  const seedInto = (state: LayoutSlices) =>
    vi.fn((update: (s: LayoutSlices) => Partial<LayoutSlices>) =>
      Object.assign(state, update(state)),
    );

  beforeEach(() => {
    commands.groupRead.mockResolvedValue(null);
  });

  it("shows one tile, the active workspace, and no leaf of the legacy tree", async () => {
    const state = restored();
    expect(leafIds(state.foregroundLayout[TEAM].root!)).toHaveLength(STALE_LEAF_COUNT);
    await hydrateLayouts(state, seedInto(state), launch);
    expect(state.foregroundLayout[TEAM].root).toEqual(leaf(LIVE));
  });

  it("with no workspace open, shows no tree: today's empty state", async () => {
    const state = { ...restored(null), workspaces: { [TEAM]: [] } } as unknown as LayoutSlices;
    await hydrateLayouts(state, seedInto(state), launch);
    expect(state.foregroundLayout[TEAM].root).toBeNull();
  });

  it("adopts no saved tab grid, and shows every workspace's terminals as tabs", async () => {
    const state = restored();
    await hydrateLayouts(state, seedInto(state), launch);
    expect(state.tabGridLayout).toEqual({});
    expect(state.gridsAsTabs).toEqual({ [`${TEAM}|${LIVE}`]: true, [CROWDED]: true });
  });

  it("writes the one tile on the first launch; the next launch reads it and ignores app-state", async () => {
    let written: MosaicNode | null = null;
    commands.groupCommit.mockImplementation(async (_org, _file, baseRev: number, ops: KitOp[]) => {
      written = applyAll(null, ops);
      return { rev: baseRev + 1 };
    });
    const first = restored();
    await hydrateLayouts(first, seedInto(first), launch);
    await flushGroupCommits();
    expect(written).toEqual(leaf(LIVE));
    // app-state keeps its launch roots, byte for byte.
    expect(savedRoot("foregroundLayout", TEAM, leaf(LIVE))).toEqual(
      launch.foregroundLayout[TEAM].root,
    );

    // The next launch: app-state still holds the legacy tree, and another tile is active.
    resetLayoutClientForTests();
    const commits = commands.groupCommit.mock.calls.length;
    commands.groupRead.mockImplementation(async (_org: string, file: { owner: string }) =>
      file.owner === "group" ? { rev: 1, tree: wire(written) } : null,
    );
    const second = restored("ws-crowded");
    await hydrateLayouts(second, seedInto(second), launch);
    await flushGroupCommits();
    expect(second.foregroundLayout[TEAM].root).toEqual(leaf(LIVE));
    expect(commands.groupCommit).toHaveBeenCalledTimes(commits);
  });

  it("with the flag off, keeps what app-state restored and reads no group file", async () => {
    flag.on = false;
    const state = restored();
    const before = structuredClone(state);
    const set = seedInto(state);
    await hydrateLayouts(state, set, launch);
    expect(set).not.toHaveBeenCalled();
    expect(state).toEqual(before);
    expect(commands.groupRead).not.toHaveBeenCalled();
    expect(commands.groupCommit).not.toHaveBeenCalled();
  });
});
