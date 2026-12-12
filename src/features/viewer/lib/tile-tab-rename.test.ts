// SPDX-License-Identifier: MIT
/**
 * A tile tab's rename changes its label only: a shell's is its terminal tab's name, an agent's the
 * name chosen for its session, both as a rename on a workspace's strip writes them. The tiles,
 * their tabs and the layout undo stack are untouched. Real store over the test terminal host.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";
import { TILE_TAG } from "@/shared/lib/terminal-layout-projection";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
const undo = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/shared/tiling/layout-undo", async (actual) => ({
  ...(await actual<typeof import("@/shared/tiling/layout-undo")>()),
  recordLayoutChange: undo.record,
}));

import {
  selectForegroundTileRoot,
  selectWorkspaceKey,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";

import {
  canRenameTileTab,
  renameTileTab,
  tileTabDisplayNamesOf,
  tileTabLabelsOf,
  tileTabSessionsOf,
} from "./tile-tab-rename";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const SHELL = "term-1";
const AGENT_SESSION = "term-2";
const AGENT = "agent:acme:default/dev";
const BOARD = "doc:acme:default/board.html";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const s = () => useViewerStore.getState();
const TREE: MosaicNode = {
  kind: "split",
  axis: "row",
  sizes: [50, 50],
  children: [
    { kind: "leaf", id: "w1" },
    { kind: "leaf", id: BOARD },
  ],
};
const ROWS = [
  {
    handle: "_worker/acme/default/dev",
    displayName: "dev",
    state: "running",
    sessionId: AGENT_SESSION,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
  } as SessionListRow,
];

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: { [TEAM]: { preset: "custom", root: TREE } } as never,
    agentIdentity: {},
  });
  seedTerminalTabs(TEAM, "w1", [
    { session: SHELL, name: "Terminal 2" },
    { session: AGENT_SESSION, name: "dev" },
  ]);
  for (const session of [SHELL, AGENT_SESSION]) {
    terminalHost().setTags(session, { [TILE_TAG]: "w1" });
    terminalHost().placeTab(session, selectWorkspaceKey(s(), TEAM, "w1"), "background");
  }
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, SHELL, AGENT], active: SHELL }]]));
  undo.record.mockClear();
});

/** The label of the tab `key`, as the tile host reads it, or null for none. */
const labelOf = (key: string, rows: readonly SessionListRow[] | null): string | null =>
  tileTabLabelsOf(s(), [key], tileTabSessionsOf([key], rows), tileTabDisplayNamesOf([key], rows))[
    key
  ] ?? null;

describe("a tile tab's rename", () => {
  it("is for a shell's and an agent's tab only", () => {
    expect(canRenameTileTab(SHELL)).toBe(true);
    expect(canRenameTileTab(AGENT)).toBe(true);
    expect(canRenameTileTab(BOARD)).toBe(false);
    expect(canRenameTileTab("notes:scratch")).toBe(false);
  });

  it("a shell's label is its terminal tab's name, and a rename writes that name", () => {
    expect(labelOf(SHELL, ROWS)).toBe("Terminal 2");
    const cells = useTileCellTabs.getState().byTeam;
    const tree = selectForegroundTileRoot(s(), TEAM);
    expect(renameTileTab(TEAM, SHELL, "build", ROWS)).toBe(true);
    expect(labelOf(SHELL, ROWS)).toBe("build");
    // The label only: no tile, tab or layout undo step changes.
    expect(useTileCellTabs.getState().byTeam).toBe(cells);
    expect(selectForegroundTileRoot(s(), TEAM)).toBe(tree);
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("an agent's label is the name its session is listed under until renamed, then the name chosen", () => {
    // Never the raw handle its key carries: the list's display name.
    const listed = ROWS.map((r) =>
      r.sessionId === AGENT_SESSION ? { ...r, displayName: "Coordinator" } : r,
    );
    expect(labelOf(AGENT, listed)).toBe("Coordinator");
    expect(renameTileTab(TEAM, AGENT, "reviewer", ROWS)).toBe(true);
    expect(labelOf(AGENT, ROWS)).toBe("reviewer");
    expect(undo.record).not.toHaveBeenCalled();
  });

  it("an agent with no running session, or a file, renames nothing", () => {
    expect(renameTileTab(TEAM, AGENT, "reviewer", [])).toBe(false);
    expect(renameTileTab(TEAM, BOARD, "board", ROWS)).toBe(false);
    expect(labelOf(BOARD, ROWS)).toBeNull();
  });
});
