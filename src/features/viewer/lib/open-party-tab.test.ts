// SPDX-License-Identifier: MIT
/**
 * The Party click over the real tile store: it opens the room's tab in the focused tile, selects
 * the one already open instead of a second, and splits off right when every tile is full. Only the
 * group-file write and the flag read are faked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  closedOf: () => [],
}));
const status = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/shared/stores/status-line-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/status-line-store")>()),
  postStatusLine: status.post,
}));

const toasts = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { cellsOfTeam, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  selectForegroundTileRoot,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { TABS_MAX, tabsOf } from "@/shared/tiling/tile-tabs";
import { installTerminalLayoutHarness, refetchTestLayout } from "@/test/terminal-layout-harness";

import type { SessionListRow } from "@/tauri/commands";

import { openPartyChat, openPartyTab } from "./open-party-tab";
import { readTileKeysFlag, resetTileKeysForTests } from "./tile-key-actions";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const BOARD = "doc:acme:default/board.html";
const PLAN = "doc:acme:default/plan.md";
const PARTY = "party:generic:/w1";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [40, 30, 30],
  children: [leaf("w1"), leaf(BOARD), leaf(PLAN)],
};
const tree = () => selectForegroundTileRoot(useViewerStore.getState(), TEAM);
const cells = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM);
const full = (cell: string) => ({
  keys: [cell, ...Array.from({ length: TABS_MAX - 1 }, (_, i) => `${cell}-${i}`)],
  active: cell,
});

function seed(focus: string) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
  useTileFocus.getState().focusTile(TEAM, focus);
  status.post.mockClear();
  toasts.info.mockClear();
}

beforeEach(async () => {
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});

describe("openPartyTab", () => {
  it("opens the room's tab in the focused tile, and a second click selects it, never a second", () => {
    seed(PLAN);
    expect(openPartyTab(TEAM, PARTY)).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, PARTY], active: PARTY });
    useTileCellTabs.getState().update(TEAM, (m) => {
      const next = new Map(m);
      next.set(PLAN, { keys: [PLAN, PARTY], active: PLAN });
      return next;
    });
    expect(openPartyTab(TEAM, PARTY)).toBe(true);
    expect(tabsOf(cells(), PLAN)).toEqual({ keys: [PLAN, PARTY], active: PARTY });
    const holders = leafWorkspaceIds(tree()).filter((c) => tabsOf(cells(), c).keys.includes(PARTY));
    expect(holders).toEqual([PLAN]);
  });

  it("splits off right of the focused tile when every tile is full", () => {
    seed(BOARD);
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          ["w1", full("w1")],
          [BOARD, full(BOARD)],
          [PLAN, full(PLAN)],
        ]),
    );
    expect(openPartyTab(TEAM, PARTY)).toBe(true);
    expect(leafWorkspaceIds(tree())).toEqual(["w1", BOARD, PARTY, PLAN]);
    expect(status.post).not.toHaveBeenCalled();
  });
});

describe("openPartyChat", () => {
  const member = {
    sessionId: "tab-pip",
    handle: "pip",
    state: "idle",
    chatWorkspaceId: "generic:/w1",
  } as SessionListRow;

  it("opens the room's Party tab once an agent has joined it", () => {
    seed(PLAN);
    useInboxSessionsStore.setState({ sessions: [member] });
    openPartyChat(TEAM, ws("w1"));
    expect(tabsOf(cells(), PLAN).keys).toContain(PARTY);
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("opens it while the sessions are still loading, never a false no-member", () => {
    seed(PLAN);
    useInboxSessionsStore.setState({ sessions: null });
    openPartyChat(TEAM, ws("w1"));
    expect(tabsOf(cells(), PLAN).keys).toContain(PARTY);
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("says no agent has joined, and opens nothing, while the room has no member", () => {
    seed(PLAN);
    useInboxSessionsStore.setState({ sessions: [{ ...member, state: "exited" }] });
    openPartyChat(TEAM, ws("w1"));
    expect(tabsOf(cells(), PLAN).keys).not.toContain(PARTY);
    expect(toasts.info).toHaveBeenCalledWith(
      "No agent has joined this workspace's party chat yet.",
      { id: "party-chat" },
    );
  });

  it("says the root workspace has no party chat", () => {
    seed(PLAN);
    useInboxSessionsStore.setState({ sessions: [member] });
    openPartyChat(TEAM, { id: "root", kind: "root", cwd: "/", status: "ready" } as Workspace);
    expect(toasts.info).toHaveBeenCalledWith("This workspace has no party chat.", {
      id: "party-chat",
    });
  });
});
