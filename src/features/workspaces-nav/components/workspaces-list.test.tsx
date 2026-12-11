// SPDX-License-Identifier: MIT
/**
 * The Workspaces list, as a person reads it: a story workspace's agents sit in its tile groups,
 * a workspace no area shows reads its own layout, no row has a dot, no "No workspace" row, rows
 * of one name are told apart by folder, and the empty state shows only with no rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, createEvent, fireEvent, render, screen, within } from "@/test-utils";

const nodes = vi.hoisted(() => ({ list: [] as unknown[] }));
const waiting = vi.hoisted(() => ({ set: new Set<string>() }));
const closed = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("../lib/close-workspace-row", () => ({
  closeWorkspaceRow: async (_teamKey: string, ws: { id: string }) => {
    closed.ids.push(ws.id);
  },
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/features/shell/components/tile-host-mount", () => ({ useTilesFlag: () => true }));
vi.mock("@/features/viewer/hooks/use-waiting-set", async (original) => ({
  ...(await original<typeof import("@/features/viewer/hooks/use-waiting-set")>()),
  useWaitingItems: () => [],
  useWaitingSessions: () => waiting.set,
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("@/features/viewer/lib/agent-list-projection", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/agent-list-projection")>()),
  useAgentListNodes: () => nodes.list,
}));
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  peekWorkspaceLayout: vi.fn(async () => ({ tree: null, tabs: new Map(), minimized: [] })),
}));

const party = vi.hoisted(() => ({
  unread: {} as Record<string, number>,
  opened: [] as unknown[][],
}));
vi.mock("@/features/workspace-chat/hooks/use-room-unread-for-you", () => ({
  useRoomUnreadForYou: (room: string | null) => (room ? (party.unread[room] ?? 0) : 0),
}));
vi.mock("@/features/viewer/lib/open-party-tab", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/open-party-tab")>()),
  openPartyChat: (...args: unknown[]) => party.opened.push(args),
}));
const renamed = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  renameTileGroup: (...args: unknown[]) => {
    renamed.calls.push(args);
    return { ok: true, name: String(args[2]), nameIsDefault: false };
  },
}));
vi.mock("@/features/shell/slots/slot-areas", async (original) => ({
  ...(await original<typeof import("@/features/shell/slots/slot-areas")>()),
  workspaceScopeOf: (_teamKey: string, id: string) => `scope:${id}`,
}));

import { renderHook } from "@testing-library/react";
import { useReveal, WorkspacesList } from "@/features/workspaces-nav/components/workspaces-list";
import { requestWorkspaceReveal } from "@/features/workspaces-nav/lib/workspace-reveal-request";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import {
  TEAM,
  seedStrip,
  shellWs,
  storyWs,
} from "@/features/viewer/components/test-utils/open-work-strip";
import { workspaceKey } from "@/shared/lib/workspace-key";
import {
  closeNamedWorkspace,
  createNamedWorkspace,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { AgentSessionRow } from "@/tauri/commands";

import { rememberClosedStory, resetClosedStoriesForTests } from "../lib/closed-stories";
import { moveWorkspace } from "../lib/workspace-placement";
import { resetStoredLayoutsForTests, useStoredLayouts } from "../lib/stored-layouts";

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (n: number): AgentSessionRow =>
  ({
    handle: `agent-${n}`,
    sessionId: `term-tab-${n}`,
    alive: true,
    name: `agave-${n}`,
  }) as unknown as AgentSessionRow;

const placeEight = (workspaceId: string) => {
  nodes.list = Array.from({ length: 8 }, (_, i) => ({
    row: row(i + 1),
    story: null,
    workspace: { id: workspaceId },
    children: [],
  }));
};

beforeEach(() => {
  resetStoredLayoutsForTests();
  nodes.list = [];
});
afterEach(() => {
  nodes.list = [];
});

const open = (name: RegExp | string) =>
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`^Show ${name}'s tiles$`) }));

describe("a story workspace with agents", () => {
  it("lists 8 agents in its tile groups, with no 'No tiles', no flat rows and no dot", () => {
    const ws = storyWs("story-1");
    seedStrip([ws]);
    placeEight(ws.id);
    const key = workspaceKey(TEAM, ws);
    const tree: MosaicNode = {
      kind: "split",
      axis: "row",
      sizes: [1, 1, 1],
      children: [leaf(ws.id), leaf("tile-a"), leaf("tile-b")],
    } as MosaicNode;
    render(<WorkspacesList teamKey={TEAM} />);
    open("story-1");
    // The file isn't read yet: placeholders, not "No tiles".
    expect(screen.queryByText("No tiles")).toBeNull();
    act(() =>
      useStoredLayouts.setState({
        byKey: {
          [key]: {
            status: "ready",
            tree,
            tabs: new Map([
              [
                "tile-a",
                { tabs: ["term-tab-1", "term-tab-2", "term-tab-3"], active: "term-tab-1" },
              ],
              ["tile-b", { tabs: ["term-tab-4"], active: "term-tab-4" }],
            ]),
            minimized: [],
          },
        },
      }),
    );
    expect(screen.queryByText("No tiles")).toBeNull();
    const rows = document.querySelectorAll("[data-agent-row]");
    expect(rows).toHaveLength(8);
    // Every agent row sits inside a tile group's tree item; none is a child of the workspace.
    for (const el of rows) expect(el.closest("[aria-label^='Tile group']")).not.toBeNull();
    // Four agents have no tab in the layout: a group each, so six groups hold the eight.
    expect(document.querySelectorAll("[data-tile-group]")).toHaveLength(6);
    expect(document.querySelector("[data-dot]")).toBeNull();
    expect(screen.queryByText(/No workspace/)).toBeNull();
  });

  it("marks an unreadable layout and offers to open it", () => {
    const ws = storyWs("story-2");
    seedStrip([ws]);
    render(<WorkspacesList teamKey={TEAM} />);
    open("story-2");
    act(() =>
      useStoredLayouts.setState({ byKey: { [workspaceKey(TEAM, ws)]: { status: "error" } } }),
    );
    expect(screen.getByText(/Layout unavailable/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open it" })).toBeInTheDocument();
  });

  it("drops the chevron, and says nothing, once the layout is read and holds no tiles", () => {
    const ws = storyWs("story-3");
    seedStrip([ws]);
    render(<WorkspacesList teamKey={TEAM} />);
    open("story-3");
    expect(screen.queryByText("No tiles")).toBeNull();
    act(() =>
      useStoredLayouts.setState({
        byKey: {
          [workspaceKey(TEAM, ws)]: {
            status: "ready",
            tree: leaf(ws.id),
            tabs: new Map(),
            minimized: [],
          },
        },
      }),
    );
    // Nothing to open: no "No tiles" line, no chevron, and the row is not an open/closed item.
    expect(screen.queryByText("No tiles")).toBeNull();
    expect(screen.queryByRole("button", { name: /story-3's tiles$/ })).toBeNull();
    expect(screen.queryByRole("group", { name: "story-3's tiles" })).toBeNull();
    expect(
      document.querySelector(`[data-workspace-row="${ws.id}"]`)?.closest("[role=treeitem]"),
    ).not.toHaveAttribute("aria-expanded");
  });
});

describe("icons and names", () => {
  it("shows the workspace icon in foreground when open, and tells shared names apart by folder", () => {
    const a = { ...shellWs("alpha"), cwd: "/code/site-ctx/content" };
    const b = { ...shellWs("beta"), cwd: "/code/docs-main/content" };
    seedStrip([a, b]);
    render(<WorkspacesList teamKey={TEAM} />);
    const icons = document.querySelectorAll("[data-workspace-icon]");
    expect(icons).toHaveLength(2);
    for (const icon of icons) {
      expect(icon.getAttribute("data-workspace-icon")).toBe("open");
      expect(icon.getAttribute("class")).toContain("text-foreground");
    }
    expect(document.querySelector("[data-dot]")).toBeNull();
    const suffixes = [...document.querySelectorAll("[data-name-suffix]")].map((el) =>
      el.textContent?.trim(),
    );
    expect(suffixes).toEqual(["· site-ctx", "· docs-main"]);
  });
});

describe("the empty state", () => {
  it("shows with no rows, and not above or below rows", () => {
    seedStrip([]);
    const { unmount } = render(<WorkspacesList teamKey={TEAM} />);
    expect(screen.getByText("No workspaces yet")).toBeInTheDocument();
    unmount();
    seedStrip([shellWs("one")]);
    render(<WorkspacesList teamKey={TEAM} />);
    expect(screen.queryByText("No workspaces yet")).toBeNull();
    expect(within(screen.getByRole("tree")).getAllByRole("treeitem").length).toBeGreaterThan(0);
  });
});

describe("a workspace is just open or closed", () => {
  afterEach(() => resetNamedWorkspacesForTests());

  it("shows no Unsaved word, no Save… action and no Saved head", async () => {
    resetNamedWorkspacesForTests();
    seedStrip([]);
    createNamedWorkspace({ name: "Fresh", createdBy: "person" });
    const gone = createNamedWorkspace({ name: "Gone", createdBy: "person" });
    closeNamedWorkspace(gone);
    render(<WorkspacesList teamKey={TEAM} />);
    const fresh = screen.getByRole("treeitem", { name: /^Fresh, open/ });
    const closed = screen.getByRole("treeitem", { name: /^Gone, closed/ });
    expect(fresh).toBeInTheDocument();
    expect(closed).toBeInTheDocument();
    expect(screen.queryByText(/unsaved/i)).toBeNull();
    expect(screen.queryByText(/Save…/)).toBeNull();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(screen.queryByText(/No saved workspaces yet/)).toBeNull();
    fireEvent.keyDown(within(closed).getByRole("button", { name: "More for Gone" }), {
      key: "Enter",
    });
    expect(screen.queryByRole("menuitem", { name: /Save/ })).toBeNull();
    expect(await screen.findByRole("menuitem", { name: /Delete workspace/ })).toBeInTheDocument();
  });
});

describe("nested workspaces", () => {
  const a = shellWs("checkout");
  const b = shellWs("payments");
  const c = shellWs("research");
  // The repo is the org part of the team key; every team in it shares the placements.
  const nest = (parents: Record<string, string>) =>
    act(() => useViewerStore.setState({ workspaceParentsByRepo: { acme: parents } }));

  afterEach(() => {
    useViewerStore.setState({
      workspaceParentsByRepo: {},
      workspaceParentsMigrated: {},
      workspaceDrillByRepo: {},
    });
    localStorage.clear();
  });

  it("shows a child under its parent after the parent's tiles, behind a 1px separator", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id });
    render(<WorkspacesList teamKey={TEAM} />);
    expect(document.querySelector(`[data-workspace-row="${b.id}"]`)).toBeNull();
    const roll = document.querySelector("[data-rollup]");
    expect(roll?.textContent).toBe("1");
    open("checkout");
    expect(document.querySelector("[data-rollup]")).toBeNull();
    const sep = document.querySelector("[data-nested-separator]");
    expect(sep).not.toBeNull();
    const child = document.querySelector(`[data-workspace-row="${b.id}"]`)!;
    expect(sep!.compareDocumentPosition(child) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(child.getAttribute("data-depth")).toBe("1");
    expect(screen.getByRole("group", { name: "checkout's workspaces" })).toContainElement(
      child as HTMLElement,
    );
  });

  it("looks as it does today when nothing is nested", () => {
    seedStrip([a, b]);
    render(<WorkspacesList teamKey={TEAM} />);
    expect(document.querySelector("[data-rollup]")).toBeNull();
    expect(document.querySelector("[data-depth]")).toBeNull();
    open("checkout");
    expect(document.querySelector("[data-nested-separator]")).toBeNull();
  });

  it("shows a search match under its parents, open", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id });
    render(<WorkspacesList teamKey={TEAM} />);
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a workspace" }), {
      target: { value: "payments" },
    });
    const child = document.querySelector(`[data-workspace-row="${b.id}"]`)!;
    expect(child).not.toBeNull();
    expect(child.getAttribute("data-depth")).toBe("1");
    expect(document.querySelector(`[data-workspace-row="${c.id}"]`)).toBeNull();
  });

  const rowEl = (id: string) => document.querySelector(`[data-workspace-row="${id}"]`)!;
  const nameButton = (id: string) => rowEl(id).querySelector<HTMLElement>("[data-tree-nav]")!;
  const dataTransfer = () => ({
    data: {} as Record<string, string>,
    effectAllowed: "",
    dropEffect: "",
    setData(type: string, value: string) {
      this.data[type] = value;
    },
    getData(type: string) {
      return this.data[type] ?? "";
    },
  });
  const drag = (from: string, onto: string) => {
    const transfer = dataTransfer();
    fireEvent.dragStart(rowEl(from), { dataTransfer: transfer });
    const over = fireEvent.dragOver(rowEl(onto), { dataTransfer: transfer });
    fireEvent.drop(rowEl(onto), { dataTransfer: transfer });
    fireEvent.dragEnd(rowEl(from), { dataTransfer: transfer });
    return { over, transfer };
  };
  const parentsNow = () => useViewerStore.getState().workspaceParentsByRepo.acme ?? {};

  it("nests a dragged workspace under the one it is dropped on, and drops it beside a row", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id });
    render(<WorkspacesList teamKey={TEAM} />);
    open("checkout");
    expect(drag(c.id, a.id).over).toBe(false);
    expect(parentsNow()).toEqual({ [b.id]: a.id, [c.id]: a.id });
    // Beside a top-level row it comes back out.
    const transfer = dataTransfer();
    fireEvent.dragStart(rowEl(c.id), { dataTransfer: transfer });
    vi.spyOn(rowEl(a.id), "getBoundingClientRect").mockReturnValue({
      top: 0,
      height: 28,
    } as DOMRect);
    // jsdom's drag events carry no pointer position of their own.
    const at = (make: typeof createEvent.dragOver) => {
      const event = make(rowEl(a.id), { dataTransfer: transfer });
      Object.defineProperty(event, "clientY", { value: 2 });
      fireEvent(rowEl(a.id), event);
    };
    at(createEvent.dragOver);
    expect(rowEl(a.id).getAttribute("data-drop")).toBe("before");
    at(createEvent.drop);
    expect(parentsNow()).toEqual({ [b.id]: a.id });
  });

  it("refuses a drop onto itself or a descendant: no drop cursor, nothing moves", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id });
    render(<WorkspacesList teamKey={TEAM} />);
    open("checkout");
    const transfer = dataTransfer();
    fireEvent.dragStart(rowEl(a.id), { dataTransfer: transfer });
    for (const onto of [b.id, a.id]) {
      const event = createEvent.dragOver(rowEl(onto), { dataTransfer: transfer });
      fireEvent(rowEl(onto), event);
      expect(event.defaultPrevented).toBe(false);
      expect((event as unknown as DragEvent).dataTransfer?.dropEffect).toBe("none");
      expect(rowEl(onto).getAttribute("data-drop")).toBe("refused");
      fireEvent.drop(rowEl(onto), { dataTransfer: transfer });
    }
    // A drag that ends over a refusing row leaves no mark on it.
    fireEvent.dragOver(rowEl(b.id), { dataTransfer: transfer });
    expect(rowEl(b.id).getAttribute("data-drop")).toBe("refused");
    fireEvent.dragEnd(rowEl(a.id), { dataTransfer: transfer });
    expect(rowEl(b.id).getAttribute("data-drop")).toBeNull();
    expect(parentsNow()).toEqual({ [b.id]: a.id });
  });

  it("opens a collapsed row after a dragged workspace rests on it for 600 ms", () => {
    vi.useFakeTimers();
    try {
      seedStrip([a, b, c]);
      nest({ [b.id]: a.id });
      render(<WorkspacesList teamKey={TEAM} />);
      const transfer = dataTransfer();
      fireEvent.dragStart(rowEl(c.id), { dataTransfer: transfer });
      fireEvent.dragOver(rowEl(a.id), { dataTransfer: transfer });
      act(() => void vi.advanceTimersByTime(500));
      expect(document.querySelector(`[data-workspace-row="${b.id}"]`)).toBeNull();
      act(() => void vi.advanceTimersByTime(150));
      expect(document.querySelector(`[data-workspace-row="${b.id}"]`)).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("drills into a workspace: its subtree is the list, under a trail, until Esc or back", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id });
    render(<WorkspacesList teamKey={TEAM} />);
    // ⌘↓ drills in; the row draws no drill button of its own.
    expect(screen.queryByRole("button", { name: /^Drill into/ })).toBeNull();
    fireEvent.keyDown(nameButton(a.id), { key: "ArrowDown", metaKey: true });
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({ acme: a.id });
    expect(rowEl(c.id)).toBeNull();
    expect(rowEl(b.id)).not.toBeNull();
    const trail = screen.getByRole("navigation", { name: "Drilled into" });
    expect(trail.textContent).toBe("All workspacescheckout");
    // The list has focus on the root, so Esc reaches it.
    expect(document.activeElement).toBe(nameButton(a.id));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({});
    expect(rowEl(c.id)).not.toBeNull();
    expect(screen.queryByTestId("workspaces-drill-trail")).toBeNull();
  });

  it("walks the trail of a nested drill, one level back at a time, and searches inside it", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id, [c.id]: b.id });
    useViewerStore.setState({ workspaceDrillByRepo: { acme: b.id } });
    render(<WorkspacesList teamKey={TEAM} />);
    expect(screen.getByRole("navigation", { name: "Drilled into" }).textContent).toBe(
      "All workspacescheckoutpayments",
    );
    expect(rowEl(a.id)).toBeNull();
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a workspace" }), {
      target: { value: "research" },
    });
    expect(rowEl(c.id)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({ acme: a.id });
    fireEvent.click(screen.getByRole("button", { name: "All workspaces" }));
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({});
  });

  it("keeps what was open while drilled in, and shows the whole list when the drill's workspace is gone", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id });
    render(<WorkspacesList teamKey={TEAM} />);
    open("checkout");
    nameButton(a.id).focus();
    fireEvent.keyDown(nameButton(a.id), { key: "ArrowDown", metaKey: true });
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(rowEl(b.id)).not.toBeNull();
    act(() => useViewerStore.setState({ workspaceDrillByRepo: { acme: "gone" } }));
    expect(rowEl(c.id)).not.toBeNull();
    expect(screen.queryByTestId("workspaces-drill-trail")).toBeNull();
  });

  it("goes to the parent row on ←, expands on →, and to the top-level row on ⌘↑", () => {
    seedStrip([a, b, c]);
    nest({ [b.id]: a.id, [c.id]: b.id });
    render(<WorkspacesList teamKey={TEAM} />);
    open("checkout");
    open("payments");
    nameButton(c.id).focus();
    fireEvent.keyDown(nameButton(c.id), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(nameButton(b.id));
    // An open row closes first.
    fireEvent.keyDown(nameButton(b.id), { key: "ArrowLeft" });
    expect(rowEl(c.id)).toBeNull();
    expect(document.activeElement).toBe(nameButton(b.id));
    fireEvent.keyDown(nameButton(b.id), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(nameButton(a.id));
    fireEvent.keyDown(nameButton(b.id), { key: "ArrowRight" });
    expect(rowEl(c.id)).not.toBeNull();
    fireEvent.keyDown(nameButton(c.id), { key: "ArrowUp", metaKey: true });
    expect(document.activeElement).toBe(nameButton(a.id));
    // ⌘↓ drills into a row with workspaces inside; a leaf has nothing to drill into.
    fireEvent.keyDown(nameButton(c.id), { key: "ArrowDown", metaKey: true });
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({});
    fireEvent.keyDown(nameButton(b.id), { key: "ArrowDown", metaKey: true });
    expect(useViewerStore.getState().workspaceDrillByRepo).toEqual({ acme: b.id });
  });

  it("draws no group sections: a saved group is not a header", () => {
    seedStrip([a, b]);
    useViewerStore.setState({ workspaceParentsMigrated: { acme: true } });
    render(<WorkspacesList teamKey={TEAM} />);
    expect(document.querySelector("[data-workspace-group]")).toBeNull();
  });
});

describe("the one list: open first, then closed", () => {
  const a = shellWs("checkout");
  const b = shellWs("payments");
  const c = shellWs("research");
  const rowEl = (id: string) => document.querySelector(`[data-workspace-row="${id}"]`)!;
  const nameButton = (id: string) => rowEl(id).querySelector<HTMLElement>("[data-tree-nav]")!;

  afterEach(() => {
    waiting.set = new Set();
    nodes.list = [];
    useViewerStore.setState({ workspaceParentsByRepo: {}, trayOrderByTeam: {} });
  });

  it("offers no sort: the open workspaces head the list, and the closed ones sit under Closed", () => {
    seedStrip([a, b]);
    render(<WorkspacesList teamKey={TEAM} />);
    expect(screen.queryByTestId("workspaces-sort")).toBeNull();
    expect(screen.queryByTestId("workspaces-show-all")).toBeNull();
    expect(screen.getByText("Open")).toBeInTheDocument();
  });

  it("shows each open row's ⌘1…9 number from the tray order", () => {
    seedStrip([a, b, c]);
    act(() => useViewerStore.setState({ trayOrderByTeam: { [TEAM]: [b.id, a.id] } }));
    render(<WorkspacesList teamKey={TEAM} />);
    expect(rowEl(b.id).querySelector("[data-jump-slot]")?.textContent).toBe("1");
    expect(rowEl(a.id).querySelector("[data-jump-slot]")?.textContent).toBe("2");
    expect(rowEl(c.id).querySelector("[data-jump-slot]")).toBeNull();
  });

  it("badges a row with how many of its agents need you, and a collapsed parent with its children's", () => {
    seedStrip([a, b]);
    act(() => useViewerStore.setState({ workspaceParentsByRepo: { acme: { [b.id]: a.id } } }));
    nodes.list = [1, 2, 3].map((n) => ({
      row: row(n),
      story: null,
      workspace: { id: b.id },
      children: [],
    }));
    waiting.set = new Set(["term-tab-1", "term-tab-3"]);
    render(<WorkspacesList teamKey={TEAM} />);
    // Collapsed, the parent carries its child's two.
    expect(rowEl(a.id).querySelector("[data-needs-you]")?.textContent).toBe("2");
    open("checkout");
    expect(rowEl(a.id).querySelector("[data-needs-you]")).toBeNull();
    expect(rowEl(b.id).querySelector("[data-needs-you]")?.textContent).toBe("2");
  });

  it("shows ◉ and the Party unread on an open row, which opens that workspace's room, and nothing at 0", () => {
    seedStrip([a, b]);
    party.unread = { [`generic:${a.cwd}`]: 3 };
    party.opened = [];
    render(<WorkspacesList teamKey={TEAM} />);
    const count = rowEl(a.id).querySelector<HTMLElement>("[data-party-count]");
    expect(count?.textContent).toBe("◉3");
    expect(rowEl(b.id).querySelector("[data-party-count]")).toBeNull();
    fireEvent.click(count!);
    expect(party.opened).toHaveLength(1);
    expect(party.opened[0]![0]).toBe(TEAM);
    expect((party.opened[0]![1] as { id: string }).id).toBe(a.id);
    party.unread = {};
  });

  it("selects on click without opening the row; the chevron or Space opens it", () => {
    seedStrip([a, b]);
    act(() => useViewerStore.setState({ workspaceParentsByRepo: { acme: { [b.id]: a.id } } }));
    render(<WorkspacesList teamKey={TEAM} />);
    fireEvent.click(nameButton(a.id));
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe(a.id);
    expect(document.querySelector(`[data-workspace-row="${b.id}"]`)).toBeNull();
    fireEvent.keyDown(nameButton(a.id), { key: " " });
    expect(document.querySelector(`[data-workspace-row="${b.id}"]`)).not.toBeNull();
  });

  it("has one Tab stop for the whole tree, which follows focus", () => {
    seedStrip([a, b, c]);
    render(<WorkspacesList teamKey={TEAM} />);
    const tree = screen.getByRole("tree", { name: "Workspaces" });
    const stops = () =>
      [...tree.querySelectorAll<HTMLElement>("[data-tree-nav]")].filter((el) => el.tabIndex === 0);
    expect(stops()).toHaveLength(1);
    nameButton(c.id).focus();
    expect(stops()).toEqual([nameButton(c.id)]);
  });

  it("brings the active workspace's row into view whenever it changes", () => {
    const scrolled: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      const id = this.getAttribute("data-workspace-row");
      if (id) scrolled.push(id);
    });
    try {
      seedStrip([a, b, c]);
      render(<WorkspacesList teamKey={TEAM} />);
      act(() =>
        useViewerStore.setState((s) => ({
          activeWorkspace: { ...s.activeWorkspace, [TEAM]: c.id },
        })),
      );
      expect(scrolled).toContain(c.id);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("Close stops the workspace's agents", () => {
  const a = shellWs("checkout");
  const b = shellWs("payments");
  const rowEl = (id: string) => document.querySelector(`[data-workspace-row="${id}"]`)!;
  const agentIn = (n: number, workspaceId: string, status: string) => ({
    row: { ...row(n), effectiveStatus: status },
    story: null,
    workspace: { id: workspaceId },
    children: [],
  });
  const closeButton = (id: string) =>
    within(rowEl(id) as HTMLElement).getByRole("button", { name: /^Close / });

  afterEach(() => {
    closed.ids = [];
    nodes.list = [];
    useViewerStore.setState({ workspaceParentsByRepo: {} });
  });

  it("closes a leaf whose agents are idle at once, with no dialog", async () => {
    seedStrip([a, b]);
    nodes.list = [agentIn(1, a.id, "idle")];
    render(<WorkspacesList teamKey={TEAM} />);
    fireEvent.click(closeButton(a.id));
    expect(screen.queryByTestId("workspace-close-confirm")).toBeNull();
    await vi.waitFor(() => expect(closed.ids).toEqual([a.id]));
  });

  it("asks first when an agent is working, naming it; Cancel closes nothing", async () => {
    seedStrip([a, b]);
    nodes.list = [agentIn(1, a.id, "thinking"), agentIn(2, a.id, "idle")];
    render(<WorkspacesList teamKey={TEAM} />);
    fireEvent.click(closeButton(a.id));
    const dialog = await screen.findByTestId("workspace-close-confirm");
    expect(dialog.querySelector('[data-closing-agent="agent-1"]')).toHaveAttribute("data-busy");
    expect(dialog.querySelector('[data-closing-agent="agent-2"]')).not.toHaveAttribute("data-busy");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(closed.ids).toEqual([]);
    fireEvent.click(closeButton(a.id));
    fireEvent.click(
      within(await screen.findByTestId("workspace-close-confirm")).getByRole("button", {
        name: "Close and stop 2 agents",
      }),
    );
    await vi.waitFor(() => expect(closed.ids).toEqual([a.id]));
  });

  it("closes a parent's open subtree, child first, after one confirm listing every agent", async () => {
    seedStrip([a, b]);
    act(() => useViewerStore.setState({ workspaceParentsByRepo: { acme: { [b.id]: a.id } } }));
    nodes.list = [agentIn(1, a.id, "idle"), agentIn(2, b.id, "idle")];
    render(<WorkspacesList teamKey={TEAM} />);
    fireEvent.click(closeButton(a.id));
    const dialog = await screen.findByTestId("workspace-close-confirm");
    expect(dialog.querySelectorAll("[data-closing-workspace]")).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close and stop 2 agents" }));
    await vi.waitFor(() => expect(closed.ids).toEqual([b.id, a.id]));
  });

  it("closes the focused row on Delete, with the same rules", async () => {
    seedStrip([a, b]);
    render(<WorkspacesList teamKey={TEAM} />);
    const name = rowEl(b.id).querySelector<HTMLElement>("[data-tree-nav]")!;
    fireEvent.keyDown(name, { key: "Delete" });
    await vi.waitFor(() => expect(closed.ids).toEqual([b.id]));
  });
});

describe("a story workspace closed from the list", () => {
  afterEach(() => {
    resetClosedStoriesForTests();
    useViewerStore.setState({ workspaceParentsByRepo: {} });
  });

  it("keeps its row under Closed, nested under its parent, until it opens again", () => {
    const parent = shellWs("checkout");
    const story = storyWs("431");
    seedStrip([parent]);
    act(() =>
      useViewerStore.setState({ workspaceParentsByRepo: { acme: { [story.id]: parent.id } } }),
    );
    rememberClosedStory(TEAM, {
      id: story.id,
      name: "431",
      storyId: "431",
      closedAtMs: 1,
    });
    render(<WorkspacesList teamKey={TEAM} />);
    // Collapsed, the parent counts it; open, it shows closed at depth 1.
    expect(document.querySelector("[data-rollup]")?.textContent).toBe("1");
    open("checkout");
    const row = document.querySelector(`[data-workspace-row="${story.id}"]`)!;
    expect(row.getAttribute("data-state")).toBe("closed");
    expect(row.getAttribute("data-depth")).toBe("1");
    // Opening it again takes it off the closed list.
    act(() => seedStrip([parent, story]));
    expect(
      document.querySelector(`[data-workspace-row="${story.id}"]`)?.getAttribute("data-state"),
    ).toBe("open");
  });
});

describe("tile groups and search keys", () => {
  const seedTwoGroups = (id: string) => {
    const ws = storyWs(id);
    seedStrip([ws]);
    render(<WorkspacesList teamKey={TEAM} />);
    open(id);
    act(() =>
      useStoredLayouts.setState({
        byKey: {
          [workspaceKey(TEAM, ws)]: {
            status: "ready",
            tree: {
              kind: "split",
              axis: "row",
              sizes: [1, 1],
              children: [leaf("tile-a"), leaf("tile-b")],
            } as MosaicNode,
            tabs: new Map([
              ["tile-a", { tabs: ["notes.md"], active: "notes.md" }],
              ["tile-b", { tabs: ["plan.md"], active: "plan.md" }],
            ]),
            minimized: [],
          },
        },
      }),
    );
    return ws;
  };
  const groupButton = (cell: string) =>
    document.querySelector<HTMLElement>(`[data-tile-group="${cell}"]`)!;

  beforeEach(() => {
    renamed.calls = [];
  });

  it("renames an open workspace's tile group on F2, through the tile header's store", () => {
    const ws = seedTwoGroups("story-rn");
    fireEvent.keyDown(groupButton("tile-a"), { key: "F2" });
    const input = screen.getByRole("textbox", { name: "Tile group name" });
    fireEvent.change(input, { target: { value: "research" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(renamed.calls).toEqual([[`scope:${ws.id}`, "tile-a", "research"]]);
  });

  it("renames on double-click and from the row's ⋯ menu; Esc changes nothing", () => {
    seedTwoGroups("story-dbl");
    fireEvent.doubleClick(groupButton("tile-b"));
    const input = screen.getByRole("textbox", { name: "Tile group name" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(renamed.calls).toEqual([]);
    expect(screen.queryByRole("textbox", { name: "Tile group name" })).toBeNull();
    const more = groupButton("tile-b").parentElement!.querySelector<HTMLElement>(
      "[aria-label^='More for']",
    );
    expect(more).not.toBeNull();
  });

  it("starts a search when a letter is typed on a row, and ⌘F goes to the search", () => {
    seedTwoGroups("story-ta");
    const search = screen.getByRole("searchbox", { name: "Find a workspace" });
    groupButton("tile-a").focus();
    fireEvent.keyDown(groupButton("tile-a"), { key: "f", metaKey: true });
    expect(document.activeElement).toBe(search);
    expect(search).toHaveValue("");
    // A key with ⌘ or ⌥, or Space (which toggles the row), types nothing.
    fireEvent.keyDown(groupButton("tile-b"), { key: "x", altKey: true });
    fireEvent.keyDown(groupButton("tile-b"), { key: " " });
    expect(search).toHaveValue("");
    fireEvent.keyDown(groupButton("tile-b"), { key: "p" });
    expect(document.activeElement).toBe(search);
    expect(search).toHaveValue("p");
  });
});

describe("the nav scrolls only when the main area's workspace changes", () => {
  const focusIn = (workspaceId: string, cell: string) =>
    act(() => useTileFocus.getState().focusTile(`scope:${workspaceId}`, cell));
  beforeEach(() => {
    useTileFocus.setState({ byTeam: {} });
    useTileCellTabs.getState().update(
      TEAM,
      () =>
        new Map([
          ["c1", { keys: ["k1"], active: "k1" }],
          ["c2", { keys: ["k2"], active: "k2" }],
        ]),
    );
  });

  it("scrolls for a reveal in a new workspace, and not when a pane takes focus away and back", () => {
    focusIn("w1", "c1");
    const { result, rerender } = renderHook(({ id }) => useReveal(TEAM, id), {
      initialProps: { id: "w1" },
    });
    expect(result.current).toMatchObject({ workspaceId: "w1", cell: "c1", scroll: true });

    // The right or bottom pane opens: focus leaves the tiles, then comes back to the same tile.
    act(() => useTileFocus.getState().blurTiles("scope:w1"));
    expect(result.current).toBeNull();
    focusIn("w1", "c1");
    expect(result.current).toMatchObject({ cell: "c1", scroll: false });

    // Another tile of the same workspace: shown, not scrolled to.
    focusIn("w1", "c2");
    expect(result.current).toMatchObject({ cell: "c2", scroll: false });

    // Another workspace in the main area: scrolled to again.
    focusIn("w2", "c1");
    rerender({ id: "w2" });
    expect(result.current).toMatchObject({ workspaceId: "w2", scroll: true });
  });

  it("an agent's open of a workspace brings its row into view, the main area unchanged", () => {
    const scrolled: string[] = [];
    const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (
      this: HTMLElement,
    ) {
      const id = this.getAttribute("data-workspace-row");
      if (id) scrolled.push(id);
    });
    try {
      const a = shellWs("checkout");
      const b = shellWs("payments");
      seedStrip([a, b]);
      render(<WorkspacesList teamKey={TEAM} />);
      scrolled.length = 0;
      act(() => requestWorkspaceReveal(TEAM, b.id));
      expect(scrolled).toEqual([b.id]);
      expect(useViewerStore.getState().activeWorkspace[TEAM]).not.toBe(b.id);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("one repo's part of the Workspaces tree", () => {
  beforeEach(() => {
    resetNamedWorkspacesForTests();
    useViewerStore.setState({ activeWorkspace: {}, workspaceParentsByRepo: {} });
  });

  const part = (over: Partial<{ query: string; current: boolean }> = {}) => ({
    query: "",
    current: true,
    holds: (cwd: string | undefined) => !cwd?.startsWith("/elsewhere"),
    ...over,
  });

  it("lists the repo's workspaces only, opening to child workspaces and never tiles", () => {
    const parent = createNamedWorkspace({ name: "Invoice app", createdBy: "person" });
    const child = createNamedWorkspace({ name: "Backend", createdBy: "person" });
    createNamedWorkspace({ name: "Other repo's", cwd: "/elsewhere/x", createdBy: "person" });
    moveWorkspace(TEAM, child, parent);
    render(<WorkspacesList teamKey={TEAM} part={part()} />);
    expect(screen.getByTestId("workspaces-tree-part")).toBeTruthy();
    expect(screen.queryByText("Other repo's")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Find a workspace" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show Invoice app's workspaces" }));
    expect(screen.getByText("Backend")).toBeTruthy();
    expect(document.querySelector("[data-nested-separator]")).toBeNull();
  });

  it("highlights the current workspace and marks the trail through its parents", () => {
    const parent = createNamedWorkspace({ name: "Invoice app", createdBy: "person" });
    const child = createNamedWorkspace({ name: "Backend", createdBy: "person" });
    moveWorkspace(TEAM, child, parent);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: child } });
    render(<WorkspacesList teamKey={TEAM} part={part()} />);
    const rowOf = (id: string) => document.querySelector(`[data-workspace-row="${id}"]`)!;
    const show = screen.queryByRole("button", { name: "Show Invoice app's workspaces" });
    if (show) fireEvent.click(show);
    expect(rowOf(parent).classList.contains("cs-workspace-trail")).toBe(true);
    expect(rowOf(child).classList.contains("cs-workspace-card-selected")).toBe(true);
    expect(rowOf(child).classList.contains("cs-workspace-trail")).toBe(false);
  });

  it("has no current workspace in a repo the window doesn't show", () => {
    const id = createNamedWorkspace({ name: "Invoice app", createdBy: "person" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: id } });
    render(<WorkspacesList teamKey={TEAM} part={part({ current: false })} />);
    const el = document.querySelector(`[data-workspace-row="${id}"]`)!;
    expect(el.classList.contains("cs-workspace-card-selected")).toBe(false);
  });

  it("searches with the tree's query", () => {
    createNamedWorkspace({ name: "Invoice app", createdBy: "person" });
    createNamedWorkspace({ name: "Hiring", createdBy: "person" });
    render(<WorkspacesList teamKey={TEAM} part={part({ query: "hir" })} />);
    expect(screen.queryByText("Invoice app")).toBeNull();
    expect(screen.getByText("Hir")).toBeTruthy();
  });
});
