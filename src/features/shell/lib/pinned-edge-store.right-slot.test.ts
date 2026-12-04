// SPDX-License-Identifier: MIT
/**
 * With the right slot on, the tiles pinned to the right bar come back into the tiles once each,
 * over the real store and tile keys: only the pin list, the group-file write, the flag read and the
 * status line are faked. The return reads the pins and never writes them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => true),
  windowFocusOwner: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
/** The group-file lane: a test holds it to see what the return does before its commit lands. */
const lane = vi.hoisted(() => ({ flush: vi.fn(async () => {}) }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  flushGroupCommits: lane.flush,
  closedOf: () => [],
  whenPlaced: () => undefined,
}));
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => {
  const real = await actual<typeof import("@/shared/tiling/layout-undo")>();
  undo.record.mockImplementation(real.recordLayoutChange);
  return { ...real, recordLayoutChange: undo.record };
});
const status = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/shared/stores/status-line-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/status-line-store")>()),
  postStatusLine: status.post,
}));
/** Each org's pins in this window, as the group store keeps them. */
const pins = vi.hoisted(() => ({
  byOrg: {} as Record<string, string[]>,
  write: vi.fn(async () => ({ ok: true as const })),
}));
vi.mock("@/shared/stores/window-pins", async () => {
  const { useOrgStore } = await import("@/shared/stores/org-store");
  return {
    readWindowPins: vi.fn(async () => pins.byOrg[useOrgStore.getState().activeOrgSlug ?? ""] ?? []),
    writeWindowPins: pins.write,
    WINDOW_PINS_MAX: 64,
  };
});
vi.mock("@/shared/windows/listen-scoped", () => ({ listenScoped: async () => () => {} }));

import {
  selectForegroundTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { readTileKeysFlag, resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";

import { openInboxWherever, returnPinnedTiles, usePinnedEdge } from "./pinned-edge-store";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const INBOX = "inbox:acme";
const SCRATCH = "notes:scratch";
const BOARD = "doc:acme:default/board.html";
const PLAN = "doc:acme:default/plan.md";
const SPEC = "doc:acme:default/spec.md";
const NOTES = "doc:acme:default/notes.md";
const ELSEWHERE = "doc:other:default/readme.md";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const s = () => useViewerStore.getState();
const tree = (team = TEAM) => selectForegroundTileRoot(s(), team);
const cells = (team = TEAM) => cellsOfTeam(useTileCellTabs.getState().byTeam, team);
/** Every key `team`'s tiles show, as a tile or a tab of one. */
const shown = (team = TEAM) =>
  leafWorkspaceIds(tree(team)).flatMap((cell) => {
    const keys = tabsOf(cells(team), cell).keys;
    return keys.length > 0 ? keys : [cell];
  });
const count = (key: string, team = TEAM) => shown(team).filter((k) => k === key).length;

/** The board tile and a workspace, in team `team`. */
function seed(
  root: MosaicNode | null = {
    kind: "split",
    axis: "row",
    sizes: [50, 50],
    children: [leaf("w1"), leaf(BOARD)],
  },
  team = TEAM,
) {
  const [org] = team.split(":");
  useViewerStore.setState({
    workspaces: { [team]: [ws("w1")] },
    activeWorkspace: { [team]: "w1" },
    foregroundLayout: (root ? { [team]: { preset: "custom", root } } : {}) as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: org, activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
}

/** No workspace open: the store adds each open one to the tree, where it takes tabs. */
function noWorkspaces() {
  useViewerStore.setState({ workspaces: {}, activeWorkspace: {} });
  refetchTestLayout();
}

/** Closes `key`'s tab as a person would have since. */
function closeTab(key: string) {
  useTileCellTabs.getState().update(TEAM, (all) => {
    const next = new Map(all);
    for (const [cell, tabs] of next) {
      if (!tabs.keys.includes(key)) continue;
      const keys = tabs.keys.filter((k) => k !== key);
      next.set(cell, { keys, active: keys[0] ?? cell });
    }
    return next;
  });
}

beforeEach(async () => {
  localStorage.clear();
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  s().applyLayout({ kind: "tiles", on: true });
  s().applyLayout({ kind: "bottomSlot", on: true });
  s().applyLayout({ kind: "rightSlot", on: true });
  await readTileKeysFlag();
  pins.byOrg = {};
  pins.write.mockClear();
  status.post.mockClear();
  undo.record.mockClear();
  lane.flush.mockClear();
  seed();
});

afterEach(() => {
  s().applyLayout({ kind: "rightSlot", on: false });
  s().applyLayout({ kind: "bottomSlot", on: false });
  usePinnedEdge.setState(usePinnedEdge.getInitialState(), true);
});

describe("returnPinnedTiles", () => {
  it("records a returned pin only once the group-file lane has committed the layout", async () => {
    pins.byOrg.acme = [PLAN];
    let land = () => {};
    lane.flush.mockImplementationOnce(() => new Promise<void>((resolve) => (land = resolve)));
    const returning = returnPinnedTiles("acme", TEAM);
    await vi.waitFor(() => expect(lane.flush).toHaveBeenCalled());
    expect(count(PLAN)).toBe(1);
    expect(localStorage.getItem("codesense.pinned-edge.returned:acme:main")).toBeNull();
    land();
    await returning;
    expect(JSON.parse(localStorage.getItem("codesense.pinned-edge.returned:acme:main")!)).toEqual([
      PLAN,
    ]);
  });

  it("places each pinned tile in the tiles, in pin order, and never writes the pins", async () => {
    pins.byOrg.acme = [PLAN, SPEC];
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(1);
    expect(count(SPEC)).toBe(1);
    const tabs = tabsOf(cells(), BOARD).keys;
    expect(tabs.indexOf(PLAN)).toBeLessThan(tabs.indexOf(SPEC));
    expect(pins.write).not.toHaveBeenCalled();
  });

  it("skips the default seeds, even pinned from a tile, and never records them", async () => {
    pins.byOrg.acme = [INBOX, SCRATCH, PLAN];
    await returnPinnedTiles("acme", TEAM);
    expect(count(INBOX)).toBe(0);
    expect(count(SCRATCH)).toBe(0);
    expect(count(PLAN)).toBe(1);
  });

  it("skips a ref from another repo unless it is already open, which it leaves as it is", async () => {
    pins.byOrg.acme = [ELSEWHERE];
    await returnPinnedTiles("acme", TEAM);
    expect(count(ELSEWHERE)).toBe(0);
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf(ELSEWHERE)] });
    await returnPinnedTiles("acme", TEAM);
    expect(count(ELSEWHERE)).toBe(1);
  });

  it("skips a key that names no tile", async () => {
    pins.byOrg.acme = ["generic:w9", PLAN];
    await returnPinnedTiles("acme", TEAM);
    expect(shown()).not.toContain("generic:w9");
    expect(count(PLAN)).toBe(1);
  });

  it("into no tree, the first pin is the one tile and the rest its tabs", async () => {
    seed(null);
    noWorkspaces();
    pins.byOrg.acme = [PLAN, SPEC];
    await returnPinnedTiles("acme", TEAM);
    expect(leafWorkspaceIds(tree())).toEqual([PLAN]);
    expect(count(SPEC)).toBe(1);
  });

  it("into a tree of workspaces alone, joins the current workspace as its tabs", async () => {
    seed(leaf("w1"));
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    expect(tabsOf(cells(), "w1").keys).toContain(PLAN);
  });

  it("with every tile full names the pin on the status line, records nothing and tries again next launch", async () => {
    const full = Array.from({ length: 64 }, (_, i) => `doc:acme:default/f${i}.md`);
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[BOARD, { keys: full, active: full[0] }]]));
    seed(leaf(BOARD));
    // An open workspace would take the pin as a tab.
    noWorkspaces();
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[BOARD, { keys: full, active: full[0] }]]));
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(0);
    expect(status.post).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining("plan.md") }),
    );
    // Room again: the next launch brings it back.
    closeTab(full[63]);
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(1);
  });

  it("places 64 pins in one commit", async () => {
    pins.byOrg.acme = Array.from({ length: 64 }, (_, i) => `doc:acme:default/p${i}.md`);
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf(BOARD), leaf(NOTES)] });
    const commits = vi.spyOn(useTileCellTabs.getState(), "update");
    await returnPinnedTiles("acme", TEAM);
    for (const key of pins.byOrg.acme) expect(count(key), key).toBe(1);
    expect(commits).toHaveBeenCalledTimes(1);
  });

  it("does nothing at the next launch, so a tile closed since stays closed", async () => {
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    closeTab(PLAN);
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(0);
  });

  it("returns a pin made with the flag off at the next launch with it on", async () => {
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    pins.byOrg.acme = [PLAN, SPEC];
    closeTab(PLAN);
    await returnPinnedTiles("acme", TEAM);
    expect(count(SPEC)).toBe(1);
    expect(count(PLAN)).toBe(0);
  });

  it("returns a second org's pins when that org is first shown", async () => {
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    const BETA = "beta:default";
    const BETA_PLAN = "doc:beta:default/plan.md";
    seed(
      {
        kind: "split",
        axis: "row",
        sizes: [50, 50],
        children: [leaf("w1"), leaf("doc:beta:default/board.html")],
      },
      BETA,
    );
    pins.byOrg.beta = [BETA_PLAN];
    await returnPinnedTiles("beta", BETA);
    expect(count(BETA_PLAN, BETA)).toBe(1);
  });

  it("is no undo step", async () => {
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(1);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("cut short between the commit and the record, the next launch finds the keys placed and records them", async () => {
    // The commit landed; the record did not.
    seed({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf(PLAN)] });
    pins.byOrg.acme = [PLAN];
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(1);
    seed();
    await returnPinnedTiles("acme", TEAM);
    expect(count(PLAN)).toBe(0);
  });
});

describe("⇧⌘I with the right slot on", () => {
  it("opens the pinned Inbox as a tile, and the bar's overlay stays closed", () => {
    usePinnedEdge.setState({ pins: [INBOX], folded: true });
    openInboxWherever(TEAM);
    expect(count(INBOX)).toBe(1);
    expect(usePinnedEdge.getState().overlay).toBe(false);
    expect(usePinnedEdge.getState().open).toBeNull();
    expect(s().rightPaneOpen).toBe(false);
  });
});
