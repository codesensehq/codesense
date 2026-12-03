// SPDX-License-Identifier: MIT
/**
 * The orphan reconcile with no tile host mounted, as while main's terminal section is hidden: the
 * cell tabs it reads are in their store, so a tile's tab stays held, and a closed satellite's
 * terminals return to their tray as soon as the owner map drops them. Real stores over the test
 * terminal host; the hook alone, no host.
 */
import { renderHook } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import {
  selectHiddenTerminalTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { __setHostDrawsWorkspaceLeavesForTest } from "@/shared/tiling/terminal-tile-window";
import { canonicalItemKey } from "@/shared/windows/item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  type SeedTab,
} from "@/test/terminal-layout-harness";

import { movingTileKeys } from "../lib/tile-terminals";
import { useTiledTerminalReconcile } from "./use-tiled-terminal-reconcile";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  terminalDetachView: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/shared/lib/current-window", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/current-window")>()),
  isMainWindow: () => true,
}));
// The session list is set below; no watch starts.
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));

installTerminalLayoutHarness();

const TEAM = "acme:default";
const CELL = "leaf-1";
const s = () => useViewerStore.getState();
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const tiled = (session: string): SeedTab => ({
  session,
  placement: "background",
  tags: { [TILE_TAG]: "w1" },
});
const tray = () => selectHiddenTerminalTabs(s(), TEAM, "w1").map((t) => t.id);
const settle = () => act(async () => new Promise((r) => setTimeout(r)));
/** The owner map main reads: each of this team's tile ids to the satellite holding it. */
const owners = (held: Record<string, string>) =>
  act(() =>
    applyOwnerMap(
      Object.fromEntries(
        Object.entries(held).map(([id, label]) => [
          canonicalItemKey({ kind: "tile", team: TEAM, id }),
          label,
        ]),
      ),
    ),
  );

beforeEach(() => {
  __setHostDrawsWorkspaceLeavesForTest(true);
  useInboxSessionsStore.setState({ sessions: [] });
  // Main's one tile holds `u` as a tab: only the store says so, with no host to draw it.
  useTileCellTabs.setState({
    byTeam: { [TEAM]: new Map([[CELL, { keys: [CELL, "u"], active: CELL }]]) },
  });
  s().applyLayout({ kind: "tiles", on: true });
  applyOwnerMap({});
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    softClosedWorkspaces: { [TEAM]: {} },
    aiStatusBySession: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root: { kind: "leaf", id: CELL } } } as never,
    foregroundLayoutByRail: {},
    stateLoaded: true,
  });
  seedTerminalTabs(TEAM, "w1", ["a", tiled("t"), tiled("u")]);
  refetchTestLayout();
});

afterEach(() => {
  movingTileKeys.clear();
  resetOwnerMapForTests();
  __setHostDrawsWorkspaceLeavesForTest(false);
  vi.restoreAllMocks();
});

describe("the tiled-terminal reconcile with no tile host mounted", () => {
  it("reads a tile's tabs from their store: a tab a cell holds stays out of the tray", async () => {
    await owners({ t: "sat-1" });
    const hook = renderHook(() => useTiledTerminalReconcile());
    await settle();
    expect(document.querySelector("[data-tile-host-mount]")).toBeNull();
    expect(useTileCellTabs.getState().byTeam[TEAM]?.get(CELL)?.keys).toEqual([CELL, "u"]);
    expect(tray()).toEqual([]);
    hook.unmount();
  });

  it("returns a closed satellite's terminal to its tray at once, once, and only that one", async () => {
    await owners({ t: "sat-1" });
    const hook = renderHook(() => useTiledTerminalReconcile());
    await settle();
    expect(tray()).toEqual([]);

    const source = await import("@/test/terminal-layout-source-mock");
    const setTags = vi.spyOn(source.terminalLayoutSourceMock, "terminalSetTags");
    // The satellite closes: its slice leaves the map, with nothing else changing.
    await owners({});
    await settle();
    expect(tray()).toEqual(["t"]);
    // A later change finds it home and moves nothing again.
    await owners({});
    await settle();
    expect(setTags).toHaveBeenCalledTimes(1);
    expect(tray()).toEqual(["t"]);
    hook.unmount();
  });
});
