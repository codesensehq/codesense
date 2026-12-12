// SPDX-License-Identifier: MIT
/**
 * A tile scope's tree (`selectScopeTileRoot`): a team key's is its foreground's, the very same
 * reference, so a host given a scope id draws what it drew given the team, and re-renders no
 * more. A workspace key names a workspace's own tree, which it has while a slot area shows it:
 * the foreground keeps its leaf stored and skips drawing it, it moves between areas with its tree,
 * and leaving folds its tree back into its leaf. Within a team, no tile is in two scopes.
 */
import "@/test/prefs-state-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("./layout-store-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./layout-store-client")>()),
  saveLayout: vi.fn(),
  readLayout: vi.fn(async () => null),
  flushGroupCommits: vi.fn(async () => {}),
}));

import {
  areaOfWorkspace,
  areaScope,
  registerSlotArea,
  sendWorkspaceToArea,
  unbindArea,
  useSlotAreas,
  workspaceScopeOf,
} from "@/features/shell/slots/slot-areas";
import {
  closeKeyInTiles,
  commitTileLayout,
  readTileKeysFlag,
  resetTileKeysForTests,
  resizeTileSplit,
  tryOpenKeyInTiles,
} from "@/features/viewer/lib/tile-key-actions";
import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import { registerLandmark } from "@/shared/tiling/landmarks";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { closeTab, moveTab, openTab, tabsOf } from "@/shared/tiling/tile-tabs";

import { flushGroupCommits, saveLayout } from "./layout-store-client";
import { useTileCellTabs } from "./tile-cell-tabs";
import { selectForegroundTileRoot, selectScopeTileRoot, useViewerStore } from "./viewer-store";

const TEAM = "acme:default";

/** A small seeded generator, so a failure names the run that made it. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const ws = (id: string) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
});
const TWO_TILES = {
  kind: "split" as const,
  axis: "row" as const,
  children: [
    { kind: "leaf" as const, id: "w1" },
    { kind: "leaf" as const, id: "w2" },
  ],
  sizes: [50, 50],
};

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { root: TWO_TILES } },
    foregroundLayoutByRail: {},
    trayMode: {},
    workspaceTileLayout: {},
    terminalLayout: { ...useViewerStore.getState().terminalLayout, tiles: true },
  } as never);
});

describe("selectScopeTileRoot", () => {
  it("a team key's tree is its foreground's, the same reference", () => {
    const s = useViewerStore.getState();
    const root = selectScopeTileRoot(s, TEAM);
    expect(root).not.toBeNull();
    expect(root).toBe(selectForegroundTileRoot(s, TEAM));
  });

  it("holds the reference across reads of unchanged state and changes it when the tree does", () => {
    const first = selectScopeTileRoot(useViewerStore.getState(), TEAM);
    // An unrelated change: a new state object, the same tree.
    useViewerStore.setState({ rightPaneOpen: !useViewerStore.getState().rightPaneOpen });
    expect(selectScopeTileRoot(useViewerStore.getState(), TEAM)).toBe(first);
    useViewerStore.setState({
      foregroundLayout: { [TEAM]: { root: { ...TWO_TILES, sizes: [30, 70] } } },
    } as never);
    expect(selectScopeTileRoot(useViewerStore.getState(), TEAM)).not.toBe(first);
  });

  it("a workspace key has no tree while no slot area shows it", () => {
    const id = workspaceKey(TEAM, ws("w1"));
    expect(selectScopeTileRoot(useViewerStore.getState(), id)).toBeNull();
  });
});

describe("a workspace a slot area shows", () => {
  const W2 = workspaceKey(TEAM, ws("w2"));
  const W1 = workspaceKey(TEAM, ws("w1"));
  const DOC = "notes:n1";
  let unregister: Array<() => void> = [];

  beforeEach(async () => {
    vi.mocked(saveLayout).mockClear();
    useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
    useTileCellTabs.setState({ byTeam: {} });
    useSlotAreas.setState({ areas: [], bindings: {} });
    unregister = [
      registerSlotArea({ id: "probe-main", primary: true }),
      registerSlotArea({ id: "probe-a", primary: false }),
      registerSlotArea({ id: "probe-b", primary: false }),
    ];
    resetTileKeysForTests();
    await readTileKeysFlag();
  });

  afterEach(() => {
    useSlotAreas.setState({ bindings: {} });
    for (const off of unregister) off();
  });

  const state = () => useViewerStore.getState();
  const stored = () => state().foregroundLayout[TEAM]?.root ?? null;
  const drawn = () => leafWorkspaceIds(selectForegroundTileRoot(state(), TEAM));

  it("is drawn in its area alone: the foreground skips its leaf and keeps it stored", () => {
    expect(sendWorkspaceToArea(W2, "probe-a")).toBe(true);
    expect(areaScope(useSlotAreas.getState(), "probe-a", TEAM)).toBe(W2);
    expect(selectScopeTileRoot(state(), W2)).toEqual({ kind: "leaf", id: "w2" });
    expect(drawn()).toEqual(["w1"]);
    expect(leafWorkspaceIds(stored())).toEqual(["w1", "w2"]);
    expect(state().boundWorkspaceKeys).toEqual([W2]);
    expect(areaOfWorkspace(TEAM, "w2")).toBe("probe-a");
    expect(workspaceScopeOf(TEAM, "w2")).toBe(W2);
  });

  it("a foreground edit while it is shown keeps its leaf in the stored tree and the file", () => {
    sendWorkspaceToArea(W2, "probe-a");
    const edited = {
      kind: "split" as const,
      axis: "row" as const,
      children: [
        { kind: "leaf" as const, id: "w1" },
        { kind: "leaf" as const, id: DOC },
      ],
      sizes: [50, 50],
    };
    expect(state().commitForegroundTileTree(TEAM, edited, { gesture: "tile.open" })).toBe(true);
    expect(drawn()).toEqual(["w1", DOC]);
    expect(leafWorkspaceIds(stored()).sort()).toEqual(["w1", "w2", DOC].sort());
    const saved = vi.mocked(saveLayout).mock.calls.at(-1)!;
    expect(saved[0]).toEqual({ kind: "foreground", teamKey: TEAM, railKey: null });
    expect(leafWorkspaceIds(saved[1]).sort()).toEqual(["w1", "w2", DOC].sort());
  });

  it("each gesture through the seam saves its own tree to its own file: open, resize, close", async () => {
    sendWorkspaceToArea(W2, "probe-a");
    const tree = {
      kind: "split" as const,
      axis: "row" as const,
      children: [
        { kind: "leaf" as const, id: "w2" },
        { kind: "leaf" as const, id: DOC },
      ],
      sizes: [50, 50],
    };
    // The seam acts on a tree with a tile of its own, as the team's does.
    state().commitWorkspaceTileTree(
      W2,
      { ...tree, children: [...tree.children].reverse() },
      {
        gesture: "tile.open",
      },
    );
    const cells = useTileCellTabs.getState().byTeam[TEAM] ?? new Map();
    expect(commitTileLayout(W2, { tree, cells }, { gesture: "tile.drop" })).toBe(true);
    expect(selectScopeTileRoot(state(), W2)).toBe(tree);
    const own = { kind: "workspace", workspaceKey: W2 };
    expect(vi.mocked(saveLayout).mock.calls.at(-1)?.slice(0, 3)).toEqual([
      own,
      tree,
      { gesture: "tile.drop" },
    ]);
    resizeTileSplit(W2, [], [30, 70]);
    expect((selectScopeTileRoot(state(), W2) as typeof tree).sizes).toEqual([30, 70]);
    expect(vi.mocked(saveLayout).mock.calls.at(-1)?.[0]).toEqual(own);
    expect(closeKeyInTiles(TEAM, DOC)).toBe(true);
    await vi.waitFor(() =>
      expect(selectScopeTileRoot(state(), W2)).toEqual({ kind: "leaf", id: "w2" }),
    );
    expect(vi.mocked(saveLayout).mock.calls.at(-1)?.[0]).toEqual(own);
    // The foreground's file was never written for any of them.
    expect(drawn()).toEqual(["w1"]);
  });

  it("sent on, it moves with its tree; sent where another shows, that one folds back; unbound, its area is empty", () => {
    sendWorkspaceToArea(W2, "probe-a");
    const tree = {
      kind: "split" as const,
      axis: "row" as const,
      children: [
        { kind: "leaf" as const, id: "w2" },
        { kind: "leaf" as const, id: DOC },
      ],
      sizes: [50, 50],
    };
    state().commitWorkspaceTileTree(W2, tree, { gesture: "tile.drop" });
    sendWorkspaceToArea(W2, "probe-b");
    expect(useSlotAreas.getState().bindings).toEqual({ "probe-b": W2 });
    expect(selectScopeTileRoot(state(), W2)).toBe(tree);

    // W1 into probe-b: W2 leaves, folding its doc into its own leaf as a tab.
    sendWorkspaceToArea(W1, "probe-b");
    expect(useSlotAreas.getState().bindings).toEqual({ "probe-b": W1 });
    expect(Object.keys(state().workspaceTileLayout)).toEqual([W1]);
    expect(tabsOf(useTileCellTabs.getState().byTeam[TEAM]!, "w2").keys).toEqual(["w2", DOC]);
    expect(drawn()).toEqual(["w2"]);
    expect(vi.mocked(saveLayout)).toHaveBeenCalledWith(
      { kind: "workspace", workspaceKey: W2 },
      null,
      { system: "workspace.flatten" },
    );

    unbindArea("probe-b");
    expect(useSlotAreas.getState().bindings).toEqual({});
    expect(areaScope(useSlotAreas.getState(), "probe-b", TEAM)).toBeNull();
    expect(state().workspaceTileLayout).toEqual({});
    expect(state().boundWorkspaceKeys).toEqual([]);
    expect(drawn()).toEqual(["w1", "w2"]);
  });

  it("unbound, its folded tabs are sent before its own file is saved empty", () => {
    sendWorkspaceToArea(W2, "probe-a");
    const tree = {
      kind: "split" as const,
      axis: "row" as const,
      children: [
        { kind: "leaf" as const, id: "w2" },
        { kind: "leaf" as const, id: DOC },
      ],
      sizes: [50, 50],
    };
    state().commitWorkspaceTileTree(W2, tree, { gesture: "tile.drop" });
    vi.mocked(saveLayout).mockClear();
    vi.mocked(flushGroupCommits).mockClear();
    unbindArea("probe-a");
    const emptied = vi
      .mocked(saveLayout)
      .mock.calls.findIndex(([target, next]) => target.kind === "workspace" && next === null);
    expect(emptied).toBeGreaterThanOrEqual(0);
    // A crash between the two writes keeps the tabs: they are queued first.
    expect(vi.mocked(flushGroupCommits)).toHaveBeenCalled();
    expect(vi.mocked(flushGroupCommits).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(saveLayout).mock.invocationCallOrder[emptied],
    );
  });

  it("unbound after its record is gone, its file keeps its tiles", () => {
    sendWorkspaceToArea(W2, "probe-a");
    state().commitWorkspaceTileTree(
      W2,
      {
        kind: "split",
        axis: "row",
        children: [
          { kind: "leaf", id: "w2" },
          { kind: "leaf", id: DOC },
        ],
        sizes: [50, 50],
      },
      { gesture: "tile.drop" },
    );
    // The workspace's record leaves the store while its area still shows it.
    useViewerStore.setState({ workspaces: { [TEAM]: [ws("w1")] } } as never);
    vi.mocked(saveLayout).mockClear();
    unbindArea("probe-a");
    expect(vi.mocked(saveLayout)).not.toHaveBeenCalledWith(
      { kind: "workspace", workspaceKey: W2 },
      null,
      expect.anything(),
    );
  });

  it("sending to an unregistered area is a programming error", () => {
    expect(() => sendWorkspaceToArea(W2, "nowhere")).toThrow("not registered");
    expect(sendWorkspaceToArea(workspaceKey(TEAM, ws("gone")), "probe-a")).toBe(false);
    expect(sendWorkspaceToArea(workspaceKey(TEAM, ws("gone")), "probe-main")).toBe(false);
    expect(useSlotAreas.getState().bindings).toEqual({});
  });

  it("sent to the primary area, it leaves its area flattened, and is the foreground's active and focused one", () => {
    sendWorkspaceToArea(W2, "probe-a");
    const tree = {
      kind: "split" as const,
      axis: "row" as const,
      children: [
        { kind: "leaf" as const, id: "w2" },
        { kind: "leaf" as const, id: DOC },
      ],
      sizes: [50, 50],
    };
    state().commitWorkspaceTileTree(W2, tree, { gesture: "tile.drop" });
    const tiles = document.body.appendChild(document.createElement("div"));
    const off = registerLandmark("tiles", tiles);
    try {
      expect(sendWorkspaceToArea(W2, "probe-main")).toBe(true);
      expect(useSlotAreas.getState().bindings).toEqual({});
      expect(areaOfWorkspace(TEAM, "w2")).toBeNull();
      // Its split folds into tabs of its own leaf, as any leaving does.
      expect(state().workspaceTileLayout).toEqual({});
      expect(tabsOf(useTileCellTabs.getState().byTeam[TEAM]!, "w2").keys).toEqual(["w2", DOC]);
      expect(drawn()).toEqual(["w1", "w2"]);
      expect(state().activeWorkspace[TEAM]).toBe("w2");
      expect(document.activeElement).toBe(tiles);
    } finally {
      off();
      tiles.remove();
    }
  });

  it("sent to the primary area while no area shows it, it is activated and nothing is bound", () => {
    sendWorkspaceToArea(W1, "probe-a");
    expect(sendWorkspaceToArea(W2, "probe-main")).toBe(true);
    expect(useSlotAreas.getState().bindings).toEqual({ "probe-a": W1 });
    expect(state().activeWorkspace[TEAM]).toBe("w2");
  });

  it("shows a workspace in at most one area over 60 random sends and unbinds", () => {
    const seed = Number(process.env.TILE_SCOPE_SEED ?? Date.now() % 1_000_000);
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2"), ws("w3")] },
    } as never);
    const keys = ["w1", "w2", "w3"].map((id) => workspaceKey(TEAM, ws(id)));
    const areas = ["probe-main", "probe-a", "probe-b"];
    for (let i = 0; i < 60; i++) {
      const op = pick(["send", "send", "unbind"] as const);
      const key = pick(keys);
      const area = pick(areas);
      if (op === "send") sendWorkspaceToArea(key, area);
      else unbindArea(area);
      const where = `seed ${seed}, op ${i} (${op} ${key} ${area})`;
      const { bindings } = useSlotAreas.getState();
      const bound = Object.values(bindings);
      expect(new Set(bound).size, where).toBe(bound.length);
      expect(bindings["probe-main"], where).toBeUndefined();
      expect([...state().boundWorkspaceKeys].sort(), where).toEqual([...bound].sort());
      expect(Object.keys(state().workspaceTileLayout).sort(), where).toEqual([...bound].sort());
      if (op === "send" && area === "probe-main") {
        expect(bound, where).not.toContain(key);
        expect(state().activeWorkspace[TEAM], where).toBe(parseWorkspaceKey(key)!.form);
      }
    }
  });

  it("activating it from the strip focuses its area and draws it nowhere else", () => {
    sendWorkspaceToArea(W2, "probe-a");
    const area = document.body.appendChild(document.createElement("div"));
    const off = registerLandmark("area:probe-a", area);
    try {
      expect(state().activateTrayWorkspace(TEAM, "w2")).toBe(true);
      expect(document.activeElement).toBe(area);
      expect(state().activeWorkspace[TEAM]).toBe("w1");
      expect(drawn()).toEqual(["w1"]);
    } finally {
      off();
      area.remove();
    }
  });

  it("a tile of its tree whose last tab ended closes from its tree", () => {
    sendWorkspaceToArea(W2, "probe-a");
    state().commitWorkspaceTileTree(
      W2,
      {
        kind: "split",
        axis: "row",
        children: [
          { kind: "leaf", id: "w2" },
          { kind: "leaf", id: DOC },
        ],
        sizes: [50, 50],
      },
      { gesture: "tile.drop" },
    );
    state().closeForegroundTile(TEAM, DOC, { gesture: "tab.close" });
    expect(selectScopeTileRoot(state(), W2)).toEqual({ kind: "leaf", id: "w2" });
    expect(vi.mocked(saveLayout).mock.calls.at(-1)?.[0]).toEqual({
      kind: "workspace",
      workspaceKey: W2,
    });
    expect(drawn()).toEqual(["w1"]);
  });

  describe("its key changing or its team closing lets it go, its tiles folded into its leaf", () => {
    const withDoc = () => {
      sendWorkspaceToArea(W2, "probe-a");
      state().commitWorkspaceTileTree(
        W2,
        {
          kind: "split",
          axis: "row",
          children: [
            { kind: "leaf", id: "w2" },
            { kind: "leaf", id: DOC },
          ],
          sizes: [50, 50],
        },
        { gesture: "tile.drop" },
      );
    };
    const letGo = () => {
      expect(state().workspaceTileLayout).toEqual({});
      expect(state().boundWorkspaceKeys).toEqual([]);
      expect(useSlotAreas.getState().bindings).toEqual({});
    };

    it("a story whose id arrives is drawn once, with no tab hidden", () => {
      const path = "/ctx/stories/w2.md";
      useViewerStore.setState({
        workspaces: { [TEAM]: [ws("w1"), { ...ws("w2"), kind: "story", storyFilePath: path }] },
      } as never);
      withDoc();
      const story = {
        fileName: "w2.md",
        filePath: path,
        title: null,
        dependsOn: null,
        status: null,
        storyText: null,
        documentType: null,
        supportingDocs: null,
        storyId: "S-9",
        sourceRepo: null,
        team: null,
      };
      state().syncWorkspaceFrontmatter(TEAM, {
        dirPath: "",
        dirName: "root",
        absoluteDirPath: "/ctx",
        stories: [story],
        subEpics: [],
        orderError: null,
        mainDoc: null,
      });
      expect(state().workspaces[TEAM]![1]!.storyId).toBe("S-9");
      letGo();
      expect(drawn()).toEqual(["w1", "w2"]);
      expect(tabsOf(useTileCellTabs.getState().byTeam[TEAM]!, "w2").keys).toEqual(["w2", DOC]);
    });

    it("a renamed team", () => {
      withDoc();
      state().rekeyTeam("acme", "default", "renamed");
      letGo();
    });

    it("a closed team", () => {
      withDoc();
      state().closeTeam(TEAM);
      letGo();
    });
  });

  it("its area going away gives it back to the foreground", () => {
    sendWorkspaceToArea(W2, "probe-a");
    unregister[1]!();
    expect(state().workspaceTileLayout).toEqual({});
    expect(useSlotAreas.getState().bindings).toEqual({});
    expect(drawn()).toEqual(["w1", "w2"]);
  });
});

describe("no tile in two scopes of a team", () => {
  const keysOf = (scope: string) => {
    const cells = useTileCellTabs.getState().byTeam[TEAM] ?? new Map();
    const tree = selectScopeTileRoot(useViewerStore.getState(), scope);
    return leafWorkspaceIds(tree).flatMap((leaf) => tabsOf(cells, leaf).keys);
  };

  it("holds over 60 random ops: open, tab moves within and between scopes, close, resize, open of a held key", async () => {
    const seed = Number(process.env.TILE_SCOPE_SEED ?? Date.now() % 1_000_000);
    const next = random(seed);
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!;
    const W2 = workspaceKey(TEAM, ws("w2"));
    useViewerStore.setState({ workspaceTileLayout: {}, boundWorkspaceKeys: [] } as never);
    useTileCellTabs.setState({ byTeam: {} });
    useSlotAreas.setState({ areas: [], bindings: {} });
    const offs = [
      registerSlotArea({ id: "probe-main", primary: true }),
      registerSlotArea({ id: "probe-a", primary: false }),
    ];
    resetTileKeysForTests();
    await readTileKeysFlag();
    try {
      sendWorkspaceToArea(W2, "probe-a");
      const scopes = [TEAM, W2];
      const docs = Array.from({ length: 6 }, (_, i) => `notes:k${i}`);
      for (let i = 0; i < 60; i++) {
        const op = pick(["open", "within", "between", "close", "resize", "held"] as const);
        const scope = pick(scopes);
        const other = scope === TEAM ? W2 : TEAM;
        const cells = useTileCellTabs.getState().byTeam[TEAM] ?? new Map();
        const tree = selectScopeTileRoot(useViewerStore.getState(), scope);
        const cell = pick(leafWorkspaceIds(tree));
        if (op === "open") tryOpenKeyInTiles(scope, pick(docs), { focus: false });
        else if (op === "held") {
          const held = keysOf(other).filter((k) => k.startsWith("notes:"));
          if (held.length > 0) tryOpenKeyInTiles(scope, pick(held), { focus: false });
        } else if (op === "within") {
          const keys = tabsOf(cells, cell).keys;
          if (keys.length > 1) {
            const moved = moveTab(cells, cell, pick(keys), 0);
            commitTileLayout(scope, { tree, cells: moved }, { gesture: "tab.reorder" });
          }
        } else if (op === "between") {
          const key = pick(
            keysOf(scope)
              .filter((k) => k.startsWith("notes:"))
              .concat([""]),
          );
          const into = pick(
            leafWorkspaceIds(selectScopeTileRoot(useViewerStore.getState(), other)),
          );
          const from = leafWorkspaceIds(tree).find((l) => tabsOf(cells, l).keys.includes(key));
          if (key && from && into) {
            const without = closeTab(cells, from, key).cells;
            const moved = openTab(without, into, key);
            commitTileLayout(
              other,
              { tree: selectScopeTileRoot(useViewerStore.getState(), other), cells: moved },
              { gesture: "tile.moveTo" },
            );
          }
        } else if (op === "close") {
          const key = pick(
            keysOf(scope)
              .filter((k) => k.startsWith("notes:"))
              .concat([""]),
          );
          if (key) closeKeyInTiles(scope, key);
          await new Promise((done) => setTimeout(done, 0));
        } else if (tree?.kind === "split") {
          resizeTileSplit(
            scope,
            [],
            tree.children.map(() => 100 / tree.children.length),
          );
        }
        const a = keysOf(TEAM);
        const b = keysOf(W2);
        expect(
          a.filter((k) => b.includes(k)),
          `seed ${seed}, op ${i} (${op})`,
        ).toEqual([]);
      }
    } finally {
      useSlotAreas.setState({ bindings: {} });
      for (const off of offs) off();
    }
  });
});
