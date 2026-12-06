// SPDX-License-Identifier: MIT
/**
 * The Workspaces list, as a person reads it: a story workspace's agents sit in its tile groups,
 * a workspace no area shows reads its own layout, no row has a dot, no "No workspace" row, rows
 * of one name are told apart by folder, and the empty state shows only with no rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, within } from "@/test-utils";

const nodes = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/features/shell/components/tile-host-mount", () => ({ useTilesFlag: () => true }));
vi.mock("@/features/viewer/hooks/use-waiting-set", async (original) => ({
  ...(await original<typeof import("@/features/viewer/hooks/use-waiting-set")>()),
  useWaitingItems: () => [],
  useWaitingSessions: () => new Set(),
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

import { WorkspacesList } from "@/features/workspaces-nav/components/workspaces-list";
import {
  TEAM,
  seedStrip,
  shellWs,
  storyWs,
} from "@/features/viewer/components/test-utils/open-work-strip";
import { workspaceKey } from "@/shared/lib/workspace-key";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { AgentSessionRow } from "@/tauri/commands";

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

  it("says 'No tiles' only once the layout is read and holds none", () => {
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
    expect(screen.getByText("No tiles")).toBeInTheDocument();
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
    expect(screen.getByText("No saved workspaces yet")).toBeInTheDocument();
    unmount();
    seedStrip([shellWs("one")]);
    render(<WorkspacesList teamKey={TEAM} />);
    expect(screen.queryByText("No saved workspaces yet")).toBeNull();
    expect(within(screen.getByRole("tree")).getAllByRole("treeitem").length).toBeGreaterThan(0);
  });
});
