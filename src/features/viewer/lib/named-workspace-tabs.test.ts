// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MosaicNode } from "@/shared/tiling/mosaic-tree";

/** The team's foreground tile tree, as the viewer would show it. */
let tree: MosaicNode | null = null;
vi.mock("@/shared/stores/viewer-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/stores/viewer-store")>()),
  selectForegroundTileRoot: () => tree,
}));

import {
  closeNamedWorkspace,
  createNamedWorkspace,
  deleteNamedWorkspace,
  duplicateNamedWorkspace,
  loadNamedWorkspaces,
  namedWorkspaceById,
  openNamedWorkspace,
  resetNamedWorkspacesForTests,
  setDeletedTabsDropper,
  setNamedWorkspacesPersistence,
  TABS_SAVE_DELAY_MS,
  type NamedWorkspacesPersistence,
  type SavedNamedWorkspace,
} from "@/shared/stores/named-workspaces";
import {
  cellsOfTeam,
  setTerminalSessionCheck,
  useTileCellTabs,
} from "@/shared/stores/tile-cell-tabs";
import { closeTab, openTab, tabsOf } from "@/shared/tiling/tile-tabs";

import {
  dropJoinedTabs,
  followJoinedTabs,
  joinedTabsOf,
  resetSharedTabsForTests,
  restoreJoinedTabs,
} from "./named-workspace-tabs";

const TEAM = "acme/core";
const DOC = "doc:acme:core/README.md";
const DASH = "dashboard:built-in:acme/overview";
const ROOM = "party:ws:lobby";

const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const join = (id: string, key: string) =>
  useTileCellTabs.getState().update(TEAM, (c) => openTab(c, id, key));

let backend: NamedWorkspacesPersistence;
let unfollow: () => void = () => {};
beforeEach(() => {
  tree = null;
  resetSharedTabsForTests();
  resetNamedWorkspacesForTests();
  useTileCellTabs.setState({ byTeam: {} });
  const records = new Map<string, SavedNamedWorkspace>();
  backend = {
    list: async () => [...records.values()].map((r) => structuredClone(r)),
    put: async (r) => void records.set(r.id, structuredClone(r)),
    delete: async (id) => void records.delete(id),
  };
  setNamedWorkspacesPersistence(backend);
  setDeletedTabsDropper(dropJoinedTabs);
  unfollow = followJoinedTabs();
});
afterEach(() => {
  unfollow();
  resetNamedWorkspacesForTests();
  useTileCellTabs.setState({ byTeam: {} });
});

/** Waits out the debounce that saves a workspace's tab change. */
const tabsSettled = () => new Promise<void>((r) => setTimeout(r, TABS_SAVE_DELAY_MS + 50));

describe("joinedTabsOf", () => {
  it("keeps the joined keys and a live terminal's, never the workspace's own id or a bare id", () => {
    setTerminalSessionCheck((id) => id === "tab-1");
    join("ws:a", DOC);
    join("ws:a", "tab-1");
    join("ws:a", "tab-gone");
    join("ws:a", ROOM);
    expect(joinedTabsOf(cells(), "ws:a")).toEqual({ keys: [DOC, "tab-1", ROOM], active: ROOM });
    useTileCellTabs.getState().update(TEAM, (c) => openTab(c, "ws:a", "ws:a"));
    expect(joinedTabsOf(cells(), "ws:a")).toEqual({ keys: [DOC, "tab-1", ROOM] });
    setTerminalSessionCheck(() => false);
    expect(joinedTabsOf(cells(), "ws:none")).toBeUndefined();
  });
});

describe("a named workspace's joined tabs", () => {
  it("save captures them, and reopening after a restart puts them back in order", async () => {
    const id = createNamedWorkspace({ name: "Docs", createdBy: "person" });
    join(id, DOC);
    join(id, DASH);
    join(id, ROOM);
    useTileCellTabs.getState().update(TEAM, (c) => openTab(c, id, DASH));
    await tabsSettled();
    expect((await backend.list())[0]?.tabs).toEqual({ keys: [DOC, DASH, ROOM], active: DASH });

    // A change after the save autosaves once it settles.
    vi.useFakeTimers();
    useTileCellTabs.getState().update(TEAM, (c) => openTab(c, id, ROOM));
    await vi.advanceTimersByTimeAsync(TABS_SAVE_DELAY_MS);
    vi.useRealTimers();
    expect((await backend.list())[0]?.tabs).toEqual({ keys: [DOC, DASH, ROOM], active: ROOM });

    // Restart: the window's cells are gone, the record is read back closed.
    unfollow();
    resetNamedWorkspacesForTests();
    useTileCellTabs.setState({ byTeam: {} });
    setNamedWorkspacesPersistence(backend);
    unfollow = followJoinedTabs();
    await loadNamedWorkspaces();
    openNamedWorkspace(id);
    restoreJoinedTabs(TEAM, id, namedWorkspaceById(id)?.tabs);
    expect(tabsOf(cells(), id)).toEqual({ keys: [id, DOC, DASH, ROOM], active: ROOM });
  });

  it("opened after a restart without its restore, keeps its record when its cell first changes", async () => {
    const id = createNamedWorkspace({ name: "Ensured", createdBy: "person" });
    join(id, DOC);
    join(id, DASH);
    await tabsSettled();

    // Restart, then an open that marks it open but puts back nothing (an MCP ensure).
    unfollow();
    resetNamedWorkspacesForTests();
    useTileCellTabs.setState({ byTeam: {} });
    setNamedWorkspacesPersistence(backend);
    unfollow = followJoinedTabs();
    await loadNamedWorkspaces();
    openNamedWorkspace(id);
    vi.useFakeTimers();
    join(id, ROOM);
    await vi.advanceTimersByTimeAsync(TABS_SAVE_DELAY_MS);
    vi.useRealTimers();
    expect((await backend.list())[0]?.tabs).toEqual({ keys: [ROOM, DOC, DASH], active: ROOM });

    // Its restore then puts the saved tabs back after the new one.
    restoreJoinedTabs(TEAM, id, namedWorkspaceById(id)?.tabs);
    expect(tabsOf(cells(), id).keys).toEqual([id, ROOM, DOC, DASH]);
  });

  it("opened after a restart without its restore, forgets a saved tab the person closes", async () => {
    const id = createNamedWorkspace({ name: "Pruned", createdBy: "person" });
    join(id, DOC);
    join(id, DASH);
    await tabsSettled();

    unfollow();
    resetNamedWorkspacesForTests();
    useTileCellTabs.setState({ byTeam: {} });
    setNamedWorkspacesPersistence(backend);
    unfollow = followJoinedTabs();
    await loadNamedWorkspaces();
    openNamedWorkspace(id);
    vi.useFakeTimers();
    join(id, ROOM);
    join(id, DOC);
    useTileCellTabs.getState().update(TEAM, (c) => closeTab(c, id, DOC).cells);
    await vi.advanceTimersByTimeAsync(TABS_SAVE_DELAY_MS);
    vi.useRealTimers();
    expect((await backend.list())[0]?.tabs).toEqual({ keys: [ROOM, DASH], active: ROOM });
  });

  it("restoring keeps the tabs already there and adds no key twice", () => {
    const id = createNamedWorkspace({ name: "Twice", createdBy: "person" });
    join(id, ROOM);
    join("ws:other", DASH);
    restoreJoinedTabs(TEAM, id, { keys: [DOC, ROOM, DASH], active: DOC });
    expect(tabsOf(cells(), id)).toEqual({ keys: [id, ROOM, DOC], active: DOC });
    expect(tabsOf(cells(), "ws:other").keys).toEqual(["ws:other", DASH]);
  });

  it("restoring leaves a key a tile of its own already shows", () => {
    const id = createNamedWorkspace({ name: "Leaf", createdBy: "person" });
    tree = {
      kind: "split",
      axis: "row",
      children: [
        { kind: "leaf", id },
        { kind: "leaf", id: DASH },
      ],
      sizes: [50, 50],
    };
    restoreJoinedTabs(TEAM, id, { keys: [DOC, DASH], active: DASH });
    expect(tabsOf(cells(), id).keys).toEqual([id, DOC]);
  });

  it("a copy keeps the tabs the original still shows when its own cell changes", () => {
    const id = createNamedWorkspace({ name: "Source", createdBy: "person" });
    join(id, DOC);
    join(id, ROOM);
    const copy = duplicateNamedWorkspace(id);
    restoreJoinedTabs(TEAM, copy, namedWorkspaceById(copy)?.tabs);
    expect(tabsOf(cells(), copy).keys).toEqual([copy]);

    // A tab joined to the copy: its record still lists the shared ones after it.
    join(copy, DASH);
    expect(namedWorkspaceById(copy)?.tabs).toEqual({ keys: [DASH, DOC, ROOM], active: DASH });
    // The original's record is its own cell's, nothing shared.
    expect(namedWorkspaceById(id)?.tabs?.keys).toEqual([DOC, ROOM]);
  });

  it("a tab moved out of a workspace leaves its record", () => {
    const id = createNamedWorkspace({ name: "Mover", createdBy: "person" });
    join(id, DOC);
    join(id, ROOM);
    useTileCellTabs
      .getState()
      .update(TEAM, (c) => openTab(closeTab(c, id, ROOM).cells, "ws:other", ROOM));
    expect(namedWorkspaceById(id)?.tabs?.keys).toEqual([DOC]);
  });

  it("closing a workspace keeps its record when the cell changes after", async () => {
    const id = createNamedWorkspace({ name: "Closed", createdBy: "person" });
    join(id, DOC);
    closeNamedWorkspace(id);
    dropJoinedTabs(id);
    // The close's write is queued behind the workspace's earlier ones: let it land.
    await new Promise((r) => setTimeout(r));
    expect((await backend.list())[0]?.tabs).toEqual({ keys: [DOC], active: DOC });
  });

  it("delete drops the workspace's cell", async () => {
    const id = createNamedWorkspace({ name: "Gone", createdBy: "person" });
    join(id, DOC);
    join("ws:other", ROOM);
    await deleteNamedWorkspace(id);
    expect(cells().has(id)).toBe(false);
    expect(cells().has("ws:other")).toBe(true);
  });
});
