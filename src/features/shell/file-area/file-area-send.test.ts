// SPDX-License-Identifier: MIT
/**
 * Send to workspace over the real stores: the list is main's workspaces (the one showing marked
 * here) then the open slots'; a send to the showing workspace is a new tile at its right edge, to
 * any other a tab of its last-focused tile (a main workspace not showing comes on screen first);
 * each is one layout step in the target's tree whose undo returns the file to the area as its
 * shown tab, reopening a closed area, and whose redo sends it again. Settings and machine
 * settings are refused with their reasons, and nothing moves. Only the group-file write and the
 * flag read are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { pageTileKey } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";

const backend = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => backend.tiles),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
const client = vi.hoisted(() => ({ saveLayout: vi.fn() }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: client.saveLayout,
}));

import {
  readTileKeysFlag,
  redoTileLayout,
  resetTileKeysForTests,
  undoTileLayout,
} from "@/features/viewer/lib/tile-key-actions";
import { getStatusLineState, resetStatusLineForTests } from "@/shared/stores/status-line-store";
import {
  selectForegroundTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import { EMPTY_FILE_AREA } from "@/shared/stores/file-area-state";

import { resetFileAreaForTests } from "./file-area";
import {
  sendDestinationsOf,
  sendFileAreaTab,
  sendRefusalOf,
  type SendDestination,
} from "./file-area-send";
import { useSlotAreas } from "../slots/slot-areas";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const PLAN = "doc:acme:default/plan.md";
const SPEC = "doc:acme:default/spec.md";
const NOTES = "doc:acme:default/notes.md";
const OTHER = "doc:acme:default/other.md";
const AGENT = "agent:acme:default/dev";
const SETTINGS = pageTileKey("virtual://settings")!;
const MACHINES = pageTileKey("virtual://machines")!;
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const SLOT = workspaceKey(TEAM, ws("w3"));
const SLOT_TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [leaf("w3"), leaf(OTHER)],
};
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [40, 30, 30],
  children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
};
const tree = () => selectForegroundTileRoot(s(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const area = () => s().fileArea;
const destinations = () => sendDestinationsOf(s(), useSlotAreas.getState().bindings, TEAM);
const to = (label: string): SendDestination => {
  const found = destinations().find((d) => d.label === label);
  if (!found) throw new Error(`no destination ${label}`);
  return found;
};

function seed(tabs: string[] = [SPEC, NOTES]) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), ws("w2"), ws("w3")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    foregroundLayoutByRail: {},
    workspaceTileLayout: { [SLOT]: SLOT_TREE },
    rightPaneOpen: true,
    fileArea: { ...EMPTY_FILE_AREA, tabs, active: tabs[0] ?? null },
  });
  useSlotAreas.setState({ areas: [], bindings: { right: SLOT }, focused: null });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
  useTileFocus.getState().focusTile(TEAM, BOARD);
  client.saveLayout.mockClear();
}

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetLayoutUndoForTests();
  resetStatusLineForTests();
  resetFileAreaForTests();
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  seed();
});
afterEach(() => {
  document.body.replaceChildren();
});

describe("what can be sent", () => {
  it("refuses Settings and machine settings with their reasons, and sends a file or an agent", () => {
    expect(sendRefusalOf(SETTINGS)).toBe(
      "Settings apply to the whole app, so they open here only.",
    );
    expect(sendRefusalOf(MACHINES)).toBe(
      "Machine settings apply to this machine, so they open here only.",
    );
    expect(sendRefusalOf(SETTINGS)).toBe(
      "Settings apply to the whole app, so they open here only.",
    );
    expect(sendRefusalOf(MACHINES)).toBe(
      "Machine settings apply to this machine, so they open here only.",
    );
    expect(sendRefusalOf(SPEC)).toBeNull();
    expect(sendRefusalOf(AGENT)).toBeNull();
  });

  it("a refused tab moves nowhere and says why", () => {
    seed([SETTINGS, SPEC]);
    expect(sendFileAreaTab(TEAM, SETTINGS, to("w1"))).toBe(false);
    expect(area().tabs).toEqual([SETTINGS, SPEC]);
    expect(client.saveLayout).not.toHaveBeenCalled();
    expect(getStatusLineState().line?.text).toBe(
      "Settings apply to the whole app, so they open here only.",
    );
  });
});

describe("the list", () => {
  it("is main's workspaces, the showing one marked here, then the open slots", () => {
    expect(destinations().map((d) => [d.label, d.here, d.group])).toEqual([
      ["w1", true, "main"],
      ["w2", false, "main"],
      ["Right · w3", false, "slot"],
    ]);
  });

  it("leaves out a slot that is closed", () => {
    useViewerStore.setState({ rightPaneOpen: false });
    expect(destinations().map((d) => d.label)).toEqual(["w1", "w2"]);
  });
});

describe("a send", () => {
  it("to the workspace main shows is a new tile right of the focused tile", () => {
    expect(sendFileAreaTab(TEAM, SPEC, to("w1"))).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, SPEC, PLAN]);
    expect(area().tabs).toEqual([NOTES]);
    expect(getStatusLineState().line).toMatchObject({ kind: "undo", action: { label: "Undo" } });
  });

  it("is one layout step: undo returns the file as the shown tab, redo sends it again", () => {
    sendFileAreaTab(TEAM, SPEC, to("w1"));
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    expect(area().tabs).toEqual([NOTES, SPEC]);
    expect(area().active).toBe(SPEC);
    expect(redoTileLayout(TEAM)).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, SPEC, PLAN]);
    expect(area().tabs).toEqual([NOTES]);
  });

  it("reopens a closed area on undo", () => {
    seed([SPEC]);
    sendFileAreaTab(TEAM, SPEC, to("w1"));
    expect(area().tabs).toEqual([]);
    undoTileLayout(TEAM);
    expect(area().tabs).toEqual([SPEC]);
  });

  it("to a main workspace that is not showing switches main to it and puts the file there", () => {
    expect(sendFileAreaTab(TEAM, SPEC, to("w2"))).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    const held = [...cells().values()].some((tabs) => tabs.keys.includes(SPEC));
    expect(held).toBe(true);
    expect(area().tabs).toEqual([NOTES]);
    undoTileLayout(TEAM);
    expect([...cells().values()].some((tabs) => tabs.keys.includes(SPEC))).toBe(false);
    expect(area().tabs).toEqual([NOTES, SPEC]);
  });

  it("to a slot's workspace is a tab of its last-focused tile, undone by that workspace's undo", () => {
    useTileFocus.getState().focusTile(SLOT, OTHER);
    expect(sendFileAreaTab(TEAM, SPEC, to("Right · w3"))).toBe(true);
    expect(tabsOf(cells(), OTHER)).toEqual({ keys: [OTHER, SPEC], active: SPEC });
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PLAN]);
    undoTileLayout(SLOT);
    expect(tabsOf(cells(), OTHER).keys).toEqual([OTHER]);
    expect(area().tabs).toEqual([NOTES, SPEC]);
  });

  it("with the tiles flag off sends nothing", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    expect(sendFileAreaTab(TEAM, SPEC, to("w1"))).toBe(false);
    expect(area().tabs).toEqual([SPEC, NOTES]);
  });
});
