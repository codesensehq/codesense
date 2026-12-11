// SPDX-License-Identifier: MIT
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EMPTY_TERMINAL_LAYOUT,
  TILE_TAG,
  USER_HIDDEN_TAG,
  type LayoutInput,
} from "@/shared/lib/terminal-layout-projection";
import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileFocus } from "@/shared/stores/tile-focus";
import {
  selectForegroundTileRoot,
  selectHiddenTerminalTabs,
  selectWorkspaceTabs,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { applyClosed } from "@/shared/tiling/apply-kit-op";
import type { KitOp } from "@/shared/tiling/kit-op";
import { resetLayoutUndoForTests } from "@/shared/tiling/layout-undo";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";
import { canonicalItemKey } from "@/shared/windows/item-key";
import { applyOwnerMap, resetOwnerMapForTests } from "@/shared/windows/owner-map";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
  terminalHost,
} from "@/test/terminal-layout-harness";

import { popClosedTab, resetClosedTabHistoryForTests } from "../lib/closed-tab-history";
import { endEndedTab, endTabs, endWorkspace } from "../lib/terminal-close";
import {
  closesWhenEmptied,
  closeWorkspaceTile,
  readTileKeysFlag,
  reopenLastClosed,
  resetTileKeysForTests,
  undoTileLayout,
  workspaceTileClosable,
} from "../lib/tile-key-actions";
import { useTileClosing } from "../lib/tile-closing";
import {
  END_SETTLE_MS,
  holdsFocus,
  useEmptyWorkspaceTileClose,
} from "./use-empty-workspace-tile-close";

/**
 * A workspace tile whose last live tab ended closes, the only tile on screen excepted; a tab's ×,
 * an agent's close and an ended tab's Close all reach it through the host dropping the tab, and a
 * clean exit counts too. A tab that moved is no end, nor one whose host went away or came back.
 * Real store over the test terminal host; only the group-file write is faked.
 */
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
/** The group file's closed list, kept as the store would keep it from each write's ops. */
const client = vi.hoisted(() => ({ closed: [] as readonly ClosedEntry[] }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: (...args: unknown[]) => {
    const [, , , gesture, closes = []] = args as [unknown, unknown, unknown, KitOp?, KitOp[]?];
    for (const op of gesture ? [gesture, ...closes] : closes) {
      client.closed = applyClosed(client.closed, op);
    }
  },
  closedOf: () => client.closed,
  whenPlaced: () => undefined,
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
// The workspace closes the rule must never reach, watched.
vi.mock("../lib/terminal-close", async (actual) => {
  const real = await actual<typeof import("../lib/terminal-close")>();
  return {
    ...real,
    endWorkspace: vi.fn(real.endWorkspace),
    closeWorkspace: vi.fn(real.closeWorkspace),
    hideWorkspace: vi.fn(real.hideWorkspace),
  };
});

installTerminalLayoutHarness();

const TEAM = "acme:default";
const OTHER_TEAM = "acme:other";
const DOC = "doc:acme:default/board.html";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (...children: MosaicNode[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  sizes: children.map(() => 100 / children.length),
  children,
});
const s = () => useViewerStore.getState();
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
const settle = () => wait(0);
/** Past the window a tab gone with no close asked here is waited on. */
const pastSettle = () => wait(END_SETTLE_MS + 50);
const openIds = () => (s().workspaces[TEAM] ?? []).map((w) => w.id);
const leaves = () => leafWorkspaceIds(selectForegroundTileRoot(s(), TEAM));
const tabsOf = (id: string) => selectWorkspaceTabs(s(), TEAM, id).map((t) => t.sessionId);
const keyOf = (id: string) => `${TEAM}|${id}`;

type Seed =
  | string
  | {
      session: string;
      placement?: "tab" | "background";
      tags?: Record<string, string>;
      role?: string;
      exit?: { code: number | null; signal?: string | null };
    };

/** Workspaces `ids` open, the first active, arranged as `root`, each with its `tabs`. */
function seed(ids: string[], root: MosaicNode, tabs: Record<string, Seed[]>) {
  useViewerStore.setState({
    workspaces: { [TEAM]: ids.map(ws) },
    activeWorkspace: { [TEAM]: ids[0] },
    softClosedWorkspaces: {},
    foregroundLayout: { [TEAM]: { preset: "custom", root } } as never,
    foregroundLayoutByRail: {},
  });
  for (const [id, sessions] of Object.entries(tabs)) seedTerminalTabs(TEAM, id, sessions as never);
  refetchTestLayout();
}

/** The host drops `session`'s tab with no close asked here, as an agent's `close_terminal_tab`
 *  does: an end once the settle window passes with it still gone. */
const hostDrops = async (session: string) => {
  await act(() => void terminalHost().closeTab(session, "kill"));
  await pastSettle();
};
/** The person ends `session`'s tab (the ×'s End, ⌘W): its close is asked here. */
const personEnds = (session: string, workspaceId: string) =>
  act(() => endTabs(TEAM, workspaceId, { tabId: session }, new Map()).then(() => {}));
/** `session`'s process exits with `code`; its tab stays, exited. */
const hostExits = (session: string, code: number | null, signal: string | null = null) =>
  act(() => void terminalHost().exit(session, code, signal));

/** Runs `ops` on the host, holding back the layouts it publishes, in order. */
function holdLayouts(ops: () => void): LayoutInput[] {
  const real = s().applyLayout;
  const held: LayoutInput[] = [];
  useViewerStore.setState({
    applyLayout: (input: LayoutInput) => {
      held.push(input);
      return "applied";
    },
  } as never);
  ops();
  useViewerStore.setState({ applyLayout: real } as never);
  return held;
}
const applyHeld = (input: LayoutInput) => act(() => void s().applyLayout(input));

/** Runs `move` on the host and applies its layouts one at a time, `gap` ms apart: a move as two
 *  layout updates, the workspace it left first. `between` runs once the first has landed. */
async function inTwoUpdates(move: () => void, gap: number, between?: () => void) {
  const held = holdLayouts(move);
  expect(held).toHaveLength(2);
  await applyHeld(held[0]);
  between?.();
  await wait(gap);
  await applyHeld(held[1]);
}

/** Every value `leaf`'s closing mark has had, by render. */
function closingMarks(leafId: string): boolean[] {
  const marks: boolean[] = [];
  renderHook(() => marks.push(useTileClosing(TEAM, leafId)));
  return marks;
}

beforeEach(async () => {
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  useTileFocus.setState({ byTeam: {} });
  resetLayoutUndoForTests();
  resetClosedTabHistoryForTests();
  resetOwnerMapForTests();
  client.closed = [];
  s().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
});
afterEach(() => {
  resetTileKeysForTests();
  vi.restoreAllMocks();
  vi.mocked(endWorkspace).mockClear();
});

describe("a workspace tile whose last tab ended", () => {
  it("closes, the tile beside it taking the space; the workspace stays open in the strip", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(openIds()).toEqual(["w1", "w2"]);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("closes when it is the Foreman workspace's, as any workspace's tile", async () => {
    const F = FOREMAN_WORKSPACE_ID;
    seed([F, "w2"], row(leaf(F), leaf("w2")), { [F]: ["a", "c"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    await personEnds("c", F);
    await pastSettle();
    expect(tabsOf(F)).toEqual([]);
    expect(leaves()).toEqual(["w2"]);
  });

  it("the person's End closes it in the same update that drops the tab, opening no fresh shell", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("a", "w1");
    expect(leaves()).toEqual(["w2"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("an idle role-tagged agent tab's End closes it as an ordinary tab's does", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {
      w1: [{ session: "lead", role: "lead" }],
      w2: ["b"],
    });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("lead", "w1");
    expect(leaves()).toEqual(["w2"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("an agent's close waits out the settle window, drawing no empty body, then closes", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const closing = renderHook(() => useTileClosing(TEAM, "w1"));
    await act(() => void terminalHost().closeTab("a", "kill"));
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(closing.result.current).toBe(true);
    await pastSettle();
    expect(leaves()).toEqual(["w2"]);
    expect(closing.result.current).toBe(false);
  });

  it("never draws its empty body: the close lands before anything renders the emptied tile", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    const frames: boolean[] = [];
    function EmptyBodyProbe() {
      const empty = useViewerStore(
        (st) =>
          leafWorkspaceIds(selectForegroundTileRoot(st, TEAM)).includes("w1") &&
          selectWorkspaceTabs(st, TEAM, "w1").length === 0,
      );
      const closing = useTileClosing(TEAM, "w1");
      frames.push(empty && !closing);
      return null;
    }
    function Rule() {
      useEmptyWorkspaceTileClose(TEAM);
      return null;
    }
    render(
      <>
        <Rule />
        <EmptyBodyProbe />
      </>,
    );
    await personEnds("a", "w1");
    expect(leaves()).toEqual(["w2"]);
    await act(() => void terminalHost().closeTab("b", "kill"));
    await pastSettle();
    expect(frames.length).toBeGreaterThan(1);
    expect(frames).not.toContain(true);
  });

  it("closes the middle of three, the two beside it filling the row", async () => {
    seed(["w1", "w2", "w3"], row(leaf("w1"), leaf("w2"), leaf("w3")), {
      w1: ["a"],
      w2: ["b"],
      w3: ["c"],
    });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("b", "w2");
    const root = selectForegroundTileRoot(s(), TEAM);
    expect(leafWorkspaceIds(root)).toEqual(["w1", "w3"]);
    expect(root?.kind === "split" && root.sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(100);
  });

  it("is one undo step: one undo brings the tile back", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(undoTileLayout(TEAM)).toBe(false);
  });

  it("hands focus to the tile beside it when the person was in it", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w1");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual([DOC, "w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe(DOC);
  });

  it("reads keyboard focus in its body as the person being in it", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    const body = document.createElement("div");
    body.dataset.tileBody = "w1";
    const button = document.createElement("button");
    body.append(button);
    document.body.append(body);
    button.focus();
    try {
      renderHook(() => useEmptyWorkspaceTileClose(TEAM));
      await hostDrops("a");
      expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe(DOC);
    } finally {
      body.remove();
    }
  });

  it("moves no focus while the person types outside the tiles, in the active workspace's tile or not", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w1");
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    try {
      renderHook(() => useEmptyWorkspaceTileClose(TEAM));
      await hostDrops("a");
      expect(leaves()).toEqual([DOC, "w2"]);
      expect(document.activeElement).toBe(input);
      expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe("w1");
    } finally {
      input.remove();
    }
  });

  it("moves no focus while the person works in another window", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w1");
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual([DOC, "w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe("w1");
  });

  it("stays when every other tile is a doc or a tile of tabs: nothing else can be the active workspace", async () => {
    seed(["w1"], row(leaf("w1"), leaf(DOC)), { w1: ["a"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const marks = closingMarks("w1");
    await hostDrops("a");
    expect(leaves()).toEqual(["w1", DOC]);
    expect(tabsOf("w1")).toEqual([]);
    expect(marks).not.toContain(true);
  });

  it("leaves focus where it is when the person was elsewhere", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf(DOC), leaf("w2")), { w1: ["a"], w2: ["b"] });
    useTileFocus.getState().focusTile(TEAM, "w2");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual([DOC, "w2"]);
    expect(useTileFocus.getState().byTeam[TEAM]?.focused).toBe("w2");
  });

  it("draws no other workspace in its place when it was the active one", async () => {
    // w3 is open but not on screen; the close of the active w1 must not draw it.
    seed(["w1", "w2", "w3"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"], w3: ["c"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("stays when it is the only tile on screen, never marked closing", async () => {
    seed(["w1"], leaf("w1"), { w1: ["a"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const marks = closingMarks("w1");
    await hostDrops("a");
    expect(leaves()).toEqual(["w1"]);
    expect(tabsOf("w1")).toEqual([]);
    expect(marks).not.toContain(true);
  });

  it("is not a workspace that never had a tab: that one stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("closes with a Hidden tab still running in the tray: the workspace and that tab stay", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {
      w1: ["a", { session: "h", placement: "background", tags: { [USER_HIDDEN_TAG]: "1" } }],
      w2: ["b"],
    });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("a", "w1");
    expect(leaves()).toEqual(["w2"]);
    expect(openIds()).toEqual(["w1", "w2"]);
    expect(selectHiddenTerminalTabs(s(), TEAM, "w1").map((t) => t.sessionId)).toEqual(["h"]);
  });

  it("stays with tiles off", async () => {
    s().applyLayout({ kind: "tiles", on: false });
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("closes a tile and nothing else: no workspace close or end, no other session ended", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {
      w1: ["a", { session: "h", placement: "background", tags: { [USER_HIDDEN_TAG]: "1" } }],
      w2: ["b"],
    });
    const closeWorkspace = vi.spyOn(s(), "closeWorkspace");
    const requestCloseWorkspace = vi.spyOn(s(), "requestCloseWorkspace");
    const hostClose = vi.spyOn(terminalHost(), "closeTab");
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(leaves()).toEqual(["w2"]);
    expect(hostClose.mock.calls.map(([session]) => session)).toEqual(["a"]);
    expect(closeWorkspace).not.toHaveBeenCalled();
    expect(requestCloseWorkspace).not.toHaveBeenCalled();
    expect(endWorkspace).not.toHaveBeenCalled();
    expect(openIds()).toEqual(["w1", "w2"]);
  });
});

describe("one step back", () => {
  it("after the person's End, one undo brings back the tile with a fresh shell, active again", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("a", "w1");
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    expect(undoTileLayout(TEAM)).toBe(true);
    await settle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(s().activeWorkspace[TEAM]).toBe("w1");
    expect(tabsOf("w1")).toHaveLength(1);
    expect(tabsOf("w1")).not.toEqual(["a"]);
    // One step: nothing of the close is left to bring back.
    expect(popClosedTab(TEAM)).toBeUndefined();
  });

  it("after the person's End, one ⇧⌘T brings back the tile with a fresh shell", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("a", "w1");
    expect(reopenLastClosed()).toBe(true);
    await settle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toHaveLength(1);
    expect(s().activeWorkspace[TEAM]).toBe("w1");
    expect(popClosedTab(TEAM)).toBeUndefined();
  });

  it("after an agent's close, one ⇧⌘T brings back the tile with a fresh shell", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(reopenLastClosed()).toBe(true);
    await settle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toHaveLength(1);
  });

  it("an undo of a close that moved no active workspace leaves the active one alone", async () => {
    seed(["w2", "w1"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("a", "w1");
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
  });

  it("the person's close racing the auto close records one step", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => void terminalHost().closeTab("a", "kill"));
    expect(closeWorkspaceTile(TEAM, "w1")).toBe(true);
    await pastSettle();
    expect(leaves()).toEqual(["w2"]);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(undoTileLayout(TEAM)).toBe(false);
  });
});

describe("a tab that left its tile without ending", () => {
  it("adopted into another workspace: the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().adoptTerminalSession(TEAM, "a", "w2"));
    await pastSettle();
    expect(tabsOf("w1")).toEqual([]);
    expect(tabsOf("w2")).toEqual(["b", "a"]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("moved to another workspace by its host: the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => void terminalHost().placeTab("a", keyOf("w2"), "tab"));
    await pastSettle();
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("moved as two layout updates, the workspace it left first: the tile stays, its closing mark cleared when the second lands", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const closing = renderHook(() => useTileClosing(TEAM, "w1"));
    let marked = false;
    await inTwoUpdates(
      () => terminalHost().placeTab("a", keyOf("w2"), "tab"),
      END_SETTLE_MS / 2,
      () => (marked = closing.result.current),
    );
    expect(marked).toBe(true);
    expect(closing.result.current).toBe(false);
    await pastSettle();
    expect(tabsOf("w2")).toEqual(["b", "a"]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("a clean exit racing a move out of the tile: that tab closes itself once the move lands", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "c"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const closing = renderHook(() => useTileClosing(TEAM, "w1"));
    const held = holdLayouts(() => {
      terminalHost().exit("c", 0);
      terminalHost().placeTab("a", keyOf("w2"), "tab");
    });
    // w1 with c exited, w1 without a, w2 with a: the first two land as one update.
    expect(held).toHaveLength(3);
    await applyHeld(held[1]);
    expect(closing.result.current).toBe(true);
    expect(tabsOf("w1")).toEqual(["c"]);
    await applyHeld(held[2]);
    expect(closing.result.current).toBe(false);
    expect(tabsOf("w1")).toEqual([]);
    expect(popClosedTab(TEAM)?.tab.sessionId).toBe("c");
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("torn off into a tile of another window: the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => {
      terminalHost().placeTab("a", keyOf("w1"), "background");
      terminalHost().setTags("a", { [TILE_TAG]: "w1" });
    });
    await pastSettle();
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("a workspace with an agent in a tile of its own keeps its tile while that agent runs, and closes when it ends", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {
      w1: ["a", { session: "t", placement: "background", tags: { [TILE_TAG]: "w1" } }],
      w2: ["b"],
    });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostDrops("a");
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
    await hostDrops("t");
    expect(leaves()).toEqual(["w2"]);
  });
});

describe("host lifetimes, switches and hydration", () => {
  it("a host restart, its tabs back later, closes no tile", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => {
      terminalHost().restart("test-epoch-restarted");
      refetchTestLayout();
    });
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    await act(() => {
      seedTerminalTabs(TEAM, "w1", ["a"]);
      seedTerminalTabs(TEAM, "w2", ["b"]);
    });
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("a host that drops out with its tabs, and is admitted again with them, closes no tile", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const { member } = terminalHost().target();
    await act(
      () =>
        void s().applyLayout({
          kind: "admission",
          row: { member, revision: "2", state: "removed", namespace: null, historical: null },
        }),
    );
    await pastSettle();
    expect(tabsOf("w1")).toEqual([]);
    expect(leaves()).toEqual(["w1", "w2"]);
    (terminalHost() as unknown as { admission: number }).admission = 3;
    await act(() => refetchTestLayout());
    await pastSettle();
    expect(tabsOf("w1")).toEqual(["a"]);
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("a switch to another workspace closes no tile", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().switchWorkspace(TEAM, "w2"));
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
  });

  it("a team switch closes no tile, and a tile whose tab ended while its team was not shown is gone once it shows", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    const hook = renderHook(({ team }) => useEmptyWorkspaceTileClose(team), {
      initialProps: { team: TEAM },
    });
    hook.rerender({ team: OTHER_TEAM });
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    await act(() => void terminalHost().closeTab("a", "kill"));
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    hook.rerender({ team: TEAM });
    await pastSettle();
    expect(leaves()).toEqual(["w2"]);
  });

  it("a team switch inside the settle window still closes the tile once its team shows again", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    const hook = renderHook(({ team }) => useEmptyWorkspaceTileClose(team), {
      initialProps: { team: TEAM },
    });
    await act(() => void terminalHost().closeTab("a", "kill"));
    hook.rerender({ team: OTHER_TEAM });
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    hook.rerender({ team: TEAM });
    await pastSettle();
    expect(leaves()).toEqual(["w2"]);
  });

  it("a team switch inside the settle window keeps a clean exit it held: once its team shows again and the tile stays, that tab closes itself", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "c"], w2: ["b"] });
    const hook = renderHook(({ team }) => useEmptyWorkspaceTileClose(team), {
      initialProps: { team: TEAM },
    });
    const held = holdLayouts(() => {
      terminalHost().exit("c", 0);
      void terminalHost().closeTab("a", "kill");
    });
    await applyHeld(held[held.length - 1]);
    expect(tabsOf("w1")).toEqual(["c"]);
    hook.rerender({ team: OTHER_TEAM });
    // The tile beside it closes while its team is not shown: w1 is the only tile, and stays.
    await act(() => void closeWorkspaceTile(TEAM, "w2"));
    await pastSettle();
    expect(tabsOf("w1")).toEqual(["c"]);
    hook.rerender({ team: TEAM });
    await pastSettle();
    expect(leaves()).toEqual(["w1"]);
    expect(tabsOf("w1")).toEqual([]);
    expect(popClosedTab(TEAM)?.tab.sessionId).toBe("c");
  });

  /** `c` exits cleanly in the same update as `a`, w1's last live tab, going: the rule holds `c`'s
   *  exit while w1's close waits out the settle window. */
  async function exitInsideSettle(reactStrictMode = false) {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "c"], w2: ["b"] });
    const hook = renderHook(({ team }) => useEmptyWorkspaceTileClose(team), {
      initialProps: { team: TEAM },
      reactStrictMode,
    });
    const held = holdLayouts(() => {
      terminalHost().exit("c", 0);
      void terminalHost().closeTab("a", "kill");
    });
    await applyHeld(held[held.length - 1]);
    expect(tabsOf("w1")).toEqual(["c"]);
    return hook;
  }

  it("an unmount inside the settle window closes the clean exit it held", async () => {
    const hook = await exitInsideSettle();
    hook.unmount();
    await pastSettle();
    expect(tabsOf("w1")).toEqual([]);
    expect(popClosedTab(TEAM)?.tab.sessionId).toBe("c");
  });

  it.each([false, true])(
    "a team switch inside the settle window carries the clean exit it held, for its team's return (StrictMode: %s)",
    async (strict) => {
      // StrictMode replays the effects once on mount: the rule unmounts and mounts again, and
      // must not stay marked unmounting after.
      const hook = await exitInsideSettle(strict);
      hook.rerender({ team: OTHER_TEAM });
      await pastSettle();
      expect(tabsOf("w1")).toEqual(["c"]);
      hook.rerender({ team: TEAM });
      await pastSettle();
      expect(leaves()).toEqual(["w2"]);
    },
  );

  it("hydration closes no tile, and keeps a tab that ended while the app was closed", async () => {
    useViewerStore.setState({ terminalLayout: EMPTY_TERMINAL_LAYOUT });
    s().applyLayout({ kind: "tiles", on: true });
    useViewerStore.setState({
      workspaces: { [TEAM]: ["w1", "w2", "w3"].map(ws) },
      activeWorkspace: { [TEAM]: "w1" },
      foregroundLayout: {
        [TEAM]: { preset: "custom", root: row(leaf("w1"), leaf("w2"), leaf("w3")) },
      } as never,
      foregroundLayoutByRail: {},
    });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    seedTerminalTabs(TEAM, "w2", [{ session: "x", exit: { code: 0 } }]);
    seedTerminalTabs(TEAM, "w3", ["c"]);
    await act(() => refetchTestLayout());
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2", "w3"]);
    expect(tabsOf("w2")).toEqual(["x"]);
  });
});

describe("a tab whose process exited", () => {
  it("cleanly, code 0: the tile closes, and undo brings it back with its tab", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 0);
    expect(leaves()).toEqual(["w2"]);
    expect(tabsOf("w1")).toEqual(["a"]);
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toEqual(["a"]);
  });

  it("cleanly beside running tabs: that tab closes itself, as its Close does, and the tile stays", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "c"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 0);
    await settle();
    expect(tabsOf("w1")).toEqual(["c"]);
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(popClosedTab(TEAM)?.tab.sessionId).toBe("a");
  });

  it("cleanly while its tile waits to close, which then cannot: nothing closes, the mark clears and that tab closes itself", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "c"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    const closing = renderHook(() => useTileClosing(TEAM, "w1"));
    const held = holdLayouts(() => {
      terminalHost().exit("c", 0);
      void terminalHost().closeTab("a", "kill");
    });
    await applyHeld(held[held.length - 1]);
    expect(closing.result.current).toBe(true);
    expect(tabsOf("w1")).toEqual(["c"]);
    // The tile beside it closes inside the window: w1 is left the only tile.
    await act(() => void closeWorkspaceTile(TEAM, "w2"));
    expect(closing.result.current).toBe(true);
    await pastSettle();
    expect(leaves()).toEqual(["w1"]);
    expect(closing.result.current).toBe(false);
    expect(tabsOf("w1")).toEqual([]);
    expect(popClosedTab(TEAM)?.tab.sessionId).toBe("c");
  });

  it("cleanly as the only tile's last tab: the tab closes itself and the tile stays, empty", async () => {
    seed(["w1"], leaf("w1"), { w1: ["a"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 0);
    await settle();
    expect(leaves()).toEqual(["w1"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("with a failure: the tile stays with its ended bar until the tab is closed", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 1);
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    await act(() => endEndedTab(TEAM, "w1", "a"));
    expect(leaves()).toEqual(["w2"]);
  });

  it("by a signal: a failure, its ended bar kept", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("a", 0, "SIGTERM");
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toEqual(["a"]);
  });

  it("one cleanly, one failed: the tile stays until the failed tab is closed", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a", "f"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await hostExits("f", 1);
    await hostExits("a", 0);
    await settle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toEqual(["f"]);
    await act(() => endEndedTab(TEAM, "w1", "f"));
    expect(leaves()).toEqual(["w2"]);
  });
});

describe("the window that closes it", () => {
  it("is the one the owner map gives the leaf: main leaves a satellite's tile alone", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    applyOwnerMap({ [canonicalItemKey({ kind: "tile", team: TEAM, id: "w1" })]: "pane-x" });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await personEnds("a", "w1");
    await pastSettle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(undoTileLayout(TEAM)).toBe(false);
  });

  it("reads focus from its own document", () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    const doc = document.implementation.createHTMLDocument("satellite");
    const body = doc.createElement("div");
    body.dataset.tileBody = "w1";
    const button = doc.createElement("button");
    body.append(button);
    doc.body.append(body);
    button.focus();
    expect(holdsFocus(s(), TEAM, "w1", doc)).toBe(true);
    expect(holdsFocus(s(), TEAM, "w2", doc)).toBe(false);
    vi.spyOn(doc, "hasFocus").mockReturnValue(false);
    expect(holdsFocus(s(), TEAM, "w1", doc)).toBe(false);
  });
});

describe("the last tab's close through the store", () => {
  it("with tiles on opens no fresh shell: the tile closes", async () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().removeTerminalTab(TEAM, "a", "w1"));
    await settle();
    expect(leaves()).toEqual(["w2"]);
    expect(tabsOf("w1")).toEqual([]);
  });

  it("with tiles off opens a fresh shell in its place, as before", async () => {
    s().applyLayout({ kind: "tiles", on: false });
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), { w1: ["a"], w2: ["b"] });
    renderHook(() => useEmptyWorkspaceTileClose(TEAM));
    await act(() => s().removeTerminalTab(TEAM, "a", "w1"));
    await settle();
    expect(leaves()).toEqual(["w1", "w2"]);
    expect(tabsOf("w1")).toHaveLength(1);
    expect(tabsOf("w1")).not.toEqual(["a"]);
  });
});

describe("whether a workspace tile can close, read from the store's state alone", () => {
  it("is true for each workspace tile, the last one too: its close leaves none active", () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {});
    expect(workspaceTileClosable(s(), TEAM, "w1")).toBe(true);
    expect(workspaceTileClosable(s(), TEAM, "w2")).toBe(true);
    expect(closeWorkspaceTile(TEAM, "w1")).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBe("w2");
    expect(workspaceTileClosable(s(), TEAM, "w2")).toBe(true);
    expect(closeWorkspaceTile(TEAM, "w2")).toBe(true);
    expect(leaves()).toEqual([]);
    expect(s().activeWorkspace[TEAM]).toBeUndefined();
    // Both stay listed, to open again.
    expect(openIds()).toEqual(["w1", "w2"]);
  });

  it("undo brings the last tile back and makes its workspace active again; redo clears it", () => {
    seed(["w1"], row(leaf("w1"), leaf("inbox:acme")), {});
    expect(closeWorkspaceTile(TEAM, "w1")).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBeUndefined();
    expect(undoTileLayout(TEAM)).toBe(true);
    expect(leaves()).toEqual(["w1", "inbox:acme"]);
    expect(s().activeWorkspace[TEAM]).toBe("w1");
    expect(undoTileLayout(TEAM, { redo: true })).toBe(true);
    expect(s().activeWorkspace[TEAM]).toBeUndefined();
  });

  it("is false for a workspace the tiles don't draw, or an unknown scope", () => {
    seed(["w1", "w2", "w3"], row(leaf("w1"), leaf("w2")), {});
    expect(workspaceTileClosable(s(), TEAM, "w3")).toBe(false);
    expect(workspaceTileClosable(s(), TEAM, "nope")).toBe(false);
    expect(workspaceTileClosable(s(), "", "w1")).toBe(false);
  });

  it("is true for the active workspace beside only docs: its close leaves none active", () => {
    seed(["w1"], row(leaf("w1"), leaf("inbox:acme")), {});
    expect(workspaceTileClosable(s(), TEAM, "w1")).toBe(true);
    expect(closeWorkspaceTile(TEAM, "w1")).toBe(true);
    expect(leaves()).toEqual(["inbox:acme"]);
    expect(s().activeWorkspace[TEAM]).toBeUndefined();
    expect(openIds()).toEqual(["w1"]);
  });

  it("closes on its own once emptied only when another workspace tile can be the active one", () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {});
    expect(closesWhenEmptied(TEAM, "w1")).toBe(true);
    seed(["w1"], row(leaf("w1"), leaf("tile:notes")), {});
    expect(closesWhenEmptied(TEAM, "w1")).toBe(false);
    seed(["w1"], leaf("w1"), {});
    expect(closesWhenEmptied(TEAM, "w1")).toBe(false);
  });

  it("never reads the DOM", () => {
    seed(["w1", "w2"], row(leaf("w1"), leaf("w2")), {});
    const query = vi.spyOn(document, "activeElement", "get");
    expect(workspaceTileClosable(s(), TEAM, "w1")).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });
});
