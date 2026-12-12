// SPDX-License-Identifier: MIT
/**
 * The tile host's cell tabs read a shell's or an agent's tab label narrowly: a session list change
 * for a session none of its tabs runs, or a store change that touches no label, redraws nothing;
 * a rename of a tab it shows does. Real stores over the test terminal host.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { SessionListRow } from "@/tauri/commands";
import { seedTerminalTabs, installTerminalLayoutHarness } from "@/test/terminal-layout-harness";

const manifests = vi.hoisted(() => ({
  read: vi.fn(async (_path: string): Promise<string> => {
    throw new Error("no manifest");
  }),
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  readFile: manifests.read,
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
}));
const asker = vi.hoisted(() => ({ confirmEnd: vi.fn(async (_: unknown) => false) }));
vi.mock("@/features/viewer/lib/terminal-close", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/terminal-close")>()),
  confirmEnd: asker.confirmEnd,
}));
const tiles = vi.hoisted(() => ({ closeTabInTiles: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>();
  tiles.closeTabInTiles.mockImplementation(real.closeTabInTiles);
  return { ...real, closeTabInTiles: tiles.closeTabInTiles };
});
const closes = vi.hoisted(() => ({ closeTileTab: vi.fn() }));
vi.mock("@/features/viewer/lib/tile-terminal-close", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/features/viewer/lib/tile-terminal-close")>();
  closes.closeTileTab.mockImplementation(real.closeTileTab);
  return { ...real, closeTileTab: closes.closeTileTab };
});
const toasts = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import {
  isTileFileDirty,
  resetTileDirtyForTests,
  setTileFileDirty,
} from "@/features/viewer/lib/tile-dirty-guard";
import {
  pinTilePreview,
  resetTilePreviewsForTests,
  setTilePreview,
} from "@/features/viewer/lib/tile-preview";
import {
  resetTilePrivateOverridesForTests,
  setTilePrivateOverride,
  showTilePrivateVersion,
} from "@/features/viewer/lib/tile-private-override";
import { reopenLastClosed } from "@/features/viewer/lib/tile-key-actions";
import { nextLayoutUndo } from "@/shared/tiling/layout-undo";
import { cellsOfTeam } from "@/shared/stores/tile-cell-tabs";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { useCellTabs } from "./use-cell-tabs";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const SHELL = "term-1";
const AGENT_SESSION = "term-2";
const AGENT = "agent:acme:default/dev";
const BOARD = "doc:acme:default/board.html";
const NOTES = "doc:acme:default/notes.md";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const row = (handle: string, sessionId: string): SessionListRow =>
  ({
    handle,
    displayName: handle,
    state: "running",
    sessionId,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
  }) as SessionListRow;
const DEV = row("_worker/acme/default/dev", AGENT_SESSION);

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    agentIdentity: {},
  });
  seedTerminalTabs(TEAM, "w1", [
    { session: SHELL, name: "Terminal 2" },
    { session: AGENT_SESSION, name: "dev" },
  ]);
  useInboxSessionsStore.setState({ sessions: [DEV] });
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([[BOARD, { keys: [BOARD, SHELL, AGENT, NOTES], active: SHELL }]]));
  resetTileDirtyForTests();
  resetTilePrivateOverridesForTests();
  resetTilePreviewsForTests();
  asker.confirmEnd.mockReset().mockResolvedValue(false);
  tiles.closeTabInTiles.mockClear();
  closes.closeTileTab.mockClear();
  toasts.error.mockClear();
});

/** The hook mounted, and how many times it has drawn. */
function mount() {
  const drawn = { count: 0 };
  const hook = renderHook(() => {
    drawn.count += 1;
    return useCellTabs(TEAM);
  });
  return { hook, drawn };
}

describe("a tile tab's label in the cell tabs", () => {
  it("shows a shell's terminal tab name", () => {
    const { hook } = mount();
    expect(hook.result.current.view.describe(SHELL).name).toBe("Terminal 2");
  });

  it("redraws nothing for a session list change about another session", () => {
    const { drawn } = mount();
    const before = drawn.count;
    act(() => useInboxSessionsStore.setState({ sessions: [DEV, row("_worker/x/y/z", "s9")] }));
    act(() => useInboxSessionsStore.setState({ sessions: [{ ...DEV, unread: 3 }] }));
    expect(drawn.count).toBe(before);
  });

  it("redraws nothing for a viewer store change that touches no label", () => {
    const { drawn } = mount();
    const before = drawn.count;
    act(() => useViewerStore.setState({ activeWorkspace: { [TEAM]: "w1", other: "w2" } }));
    expect(drawn.count).toBe(before);
  });

  it("redraws with an agent's new name once its session is renamed", () => {
    const { hook } = mount();
    act(() => useViewerStore.getState().renameTerminalTab(TEAM, AGENT_SESSION, "reviewer"));
    expect(hook.result.current.view.describe(AGENT).name).toBe("reviewer");
  });
});

describe("an HTML tab in a dashboard's folder in the cell tabs", () => {
  const PAGE = "doc:acme:default/sales/index.html";
  const PLAIN = "doc:acme:default/site/index.html";
  const ROOT = "/orgs/acme";

  beforeEach(() => {
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root: ROOT }] as never });
    useTileCellTabs
      .getState()
      .update(TEAM, () => new Map([[PAGE, { keys: [PAGE, PLAIN], active: PAGE }]]));
    manifests.read.mockImplementation(async (path: string) => {
      if (path === `${ROOT}/default/content/sales/dashboard.yml`) return "title: Sales board\n";
      throw new Error("no manifest");
    });
  });

  it("is named by the dashboard's title, its tooltip still naming the file", async () => {
    const { hook } = mount();
    await vi.waitFor(() =>
      expect(hook.result.current.view.describe(PAGE).name).toBe("Sales board"),
    );
    expect(hook.result.current.view.describe(PAGE).fullName).toContain("index.html");
  });

  it("keeps the file's name in a folder with no dashboard", async () => {
    const { hook } = mount();
    await vi.waitFor(() =>
      expect(hook.result.current.view.describe(PAGE).name).toBe("Sales board"),
    );
    expect(hook.result.current.view.describe(PLAIN).name).toBe("index.html");
  });
});

describe("the Notes tab's unsaved dot", () => {
  const SCRATCH = "notes:scratch";

  it("shows while an edit has not reached disk, or its save failed, and clears once saved", () => {
    const { hook } = mount();
    expect(hook.result.current.view.describe(SCRATCH).dirty).toBe(false);
    act(() => useViewerStore.setState({ noteSave: { id: "n1", state: "unsaved" } }));
    expect(hook.result.current.view.describe(SCRATCH).dirty).toBe(true);
    act(() => useViewerStore.setState({ noteSave: { id: "n1", state: "failed" } }));
    expect(hook.result.current.view.describe(SCRATCH).dirty).toBe(true);
    act(() => useViewerStore.setState({ noteSave: null }));
    expect(hook.result.current.view.describe(SCRATCH).dirty).toBe(false);
  });

  it("marks no other tab, and asks nothing before the Notes tab closes", () => {
    const { hook } = mount();
    act(() => useViewerStore.setState({ noteSave: { id: "n1", state: "unsaved" } }));
    expect(hook.result.current.view.describe(BOARD).dirty).toBe(false);
    expect(isTileFileDirty(SCRATCH)).toBe(false);
    act(() => useViewerStore.setState({ noteSave: null }));
  });
});

describe("a file tab's unsaved edits in the cell tabs", () => {
  const keys = () => cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM).get(BOARD)?.keys;
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));

  it("marks the tab dirty while its editor reports unsaved edits, and clean after", () => {
    const { hook } = mount();
    expect(hook.result.current.view.describe(NOTES).dirty).toBe(false);
    act(() => setTileFileDirty(NOTES, true));
    expect(hook.result.current.view.describe(NOTES).dirty).toBe(true);
    act(() => setTileFileDirty(NOTES, false));
    expect(hook.result.current.view.describe(NOTES).dirty).toBe(false);
  });

  it("asks before closing a dirty file, and keeps it and its edits on a cancel", async () => {
    const { hook } = mount();
    act(() => setTileFileDirty(NOTES, true));
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    await settle();
    expect(asker.confirmEnd).toHaveBeenCalledOnce();
    expect(asker.confirmEnd.mock.calls[0][0]).toMatchObject({ confirmLabel: "Discard" });
    expect(keys()).toContain(NOTES);
    expect(isTileFileDirty(NOTES)).toBe(true);
  });

  it("closes a dirty file once its edits are discarded", async () => {
    asker.confirmEnd.mockResolvedValue(true);
    const { hook } = mount();
    act(() => setTileFileDirty(NOTES, true));
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    await settle();
    expect(keys()).not.toContain(NOTES);
    expect(isTileFileDirty(NOTES)).toBe(false);
  });

  it("closes a file's tab by its ✕ or its unsaved dot as ⌘W does, so ⇧⌘T can reopen it", () => {
    // The tile keys take the close when the tiles are on screen; the bar's own close is the
    // fallback. The dot is the ✕'s button while the file is dirty: both call onClose.
    tiles.closeTabInTiles
      .mockReturnValueOnce(Promise.resolve({ closed: true }))
      .mockReturnValueOnce(Promise.resolve({ closed: true }));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    act(() => setTileFileDirty(NOTES, true));
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    expect(tiles.closeTabInTiles.mock.calls).toEqual([
      [TEAM, BOARD, NOTES],
      [TEAM, BOARD, NOTES],
    ]);
    expect(asker.confirmEnd).not.toHaveBeenCalled();
    expect(keys()).toContain(NOTES);
  });

  it("closes every tab by its ✕ as ⌘W does: a shell, an agent, any other tab", () => {
    const { hook } = mount();
    for (const key of [SHELL, AGENT, "browser:site"])
      act(() => hook.result.current.view.onClose(BOARD, key));
    expect(tiles.closeTabInTiles.mock.calls).toEqual([
      [TEAM, BOARD, SHELL],
      [TEAM, BOARD, AGENT],
      [TEAM, BOARD, "browser:site"],
    ]);
  });

  it("an agent's ✕ can be reopened by ⇧⌘T, and undone", async () => {
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, AGENT));
    await settle();
    expect(keys()).not.toContain(AGENT);
    expect(nextLayoutUndo(`foreground:${TEAM}`)).not.toBeNull();
    expect(reopenLastClosed()).toBe(true);
    expect(keys()).toContain(AGENT);
  });

  it("closes a clean file without asking", async () => {
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    await settle();
    expect(asker.confirmEnd).not.toHaveBeenCalled();
    expect(keys()).not.toContain(NOTES);
  });
});

describe("a file tab's private override in the cell tabs", () => {
  const MINE = {
    path: "/h/users/42/scratch/orgs/acme/default/content/notes.md",
    contentRoot: "/h/users/42/scratch/orgs/acme/default/content",
    shown: true,
  };

  it("shows the Private override chip while the tile shows the private file", () => {
    const { hook } = mount();
    expect(hook.result.current.view.describe(NOTES).chip).toBeUndefined();
    act(() => setTilePrivateOverride(NOTES, MINE));
    const face = hook.result.current.view.describe(NOTES);
    expect(face.chip).toBeTruthy();
    expect(face.fullName).toContain("Private override");
    act(() => showTilePrivateVersion(NOTES, false));
    expect(hook.result.current.view.describe(NOTES).chip).toBeUndefined();
  });
});

describe("a file tab's preview in the cell tabs", () => {
  it("is a preview while it is in the cell it opened in, until it is pinned", () => {
    const { hook } = mount();
    expect(hook.result.current.view.describe(NOTES).preview).toBe(false);
    act(() => setTilePreview(NOTES, BOARD));
    expect(hook.result.current.view.describe(NOTES).preview).toBe(true);
    act(() => pinTilePreview(NOTES));
    expect(hook.result.current.view.describe(NOTES).preview).toBe(false);
  });

  it("is pinned once its tab is in another cell", () => {
    const { hook } = mount();
    act(() => setTilePreview(NOTES, "elsewhere"));
    expect(hook.result.current.view.describe(NOTES).preview).toBe(false);
  });
});

describe("+ New tab in the cell tabs", () => {
  it("is every tree's: the team's, and a shown workspace's own", () => {
    const team = renderHook(() => useCellTabs(TEAM)).result.current.view;
    expect(team.onNewTab).toBeTypeOf("function");
    expect(team.newTabMenuOf).toBeTypeOf("function");
    const shown = renderHook(() => useCellTabs(TEAM, `${TEAM}|w1`)).result.current.view;
    expect(shown.onNewTab).toBeTypeOf("function");
    expect(shown.newTabMenuOf).toBeTypeOf("function");
    expect(shown.onNewTabRequest).toBeTypeOf("function");
  });
});

describe("a tile tab's close that doesn't happen", () => {
  const settle = () => act(() => new Promise((r) => setTimeout(r, 0)));
  const refused = (reason: string) => ({ closed: false, reason, fix: `fix for ${reason}` });

  it.each(["checkFailed", "probeFailed"])("a %s close says so, naming the tab", async (reason) => {
    closes.closeTileTab.mockResolvedValueOnce(refused(reason));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, SHELL));
    await settle();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Terminal 2”", {
      description: `fix for ${reason}`,
    });
  });

  it("a shell that couldn't be ended says it is still in the tray", async () => {
    closes.closeTileTab.mockResolvedValueOnce(refused("endFailed"));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, SHELL));
    await settle();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Terminal 2”", {
      description: "It’s still running in this workspace’s tray.",
    });
  });

  it("a rejected close says so, and the tab stays", async () => {
    closes.closeTileTab.mockRejectedValueOnce(new Error("The host has gone."));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, SHELL));
    await settle();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “Terminal 2”", {
      description: "The host has gone. The tab is still open.",
    });
    expect(cellsOfTeam(useTileCellTabs.getState().byTeam, TEAM).get(BOARD)?.keys).toContain(SHELL);
  });

  it("a file tab's close whose check failed says so, naming the file", async () => {
    tiles.closeTabInTiles.mockReturnValueOnce(Promise.resolve(refused("checkFailed")));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    await settle();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “notes.md”", {
      description: "fix for checkFailed",
    });
  });

  it("a file tab's rejected close says so", async () => {
    tiles.closeTabInTiles.mockReturnValueOnce(Promise.reject(new Error("The host has gone.")));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    await settle();
    expect(toasts.error).toHaveBeenCalledWith("Couldn’t close “notes.md”", {
      description: "The host has gone. The tab is still open.",
    });
  });

  it("a file tab whose discard was declined stays silent", async () => {
    tiles.closeTabInTiles.mockReturnValueOnce(Promise.resolve(refused("unsavedEdits")));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, NOTES));
    await settle();
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "notHeld"])("a %s close stays silent", async (reason) => {
    closes.closeTileTab.mockResolvedValueOnce(refused(reason));
    const { hook } = mount();
    act(() => hook.result.current.view.onClose(BOARD, SHELL));
    await settle();
    expect(closes.closeTileTab).toHaveBeenCalledWith(TEAM, BOARD, SHELL, expect.anything());
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
