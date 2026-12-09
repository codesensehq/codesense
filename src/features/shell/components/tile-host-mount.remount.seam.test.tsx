// SPDX-License-Identifier: MIT
/**
 * Seam test: with tiles on, a change to one tile never remounts another tile's panes. The real
 * tile host mount, the real store and the real workspace leaf body; each terminal pane is a
 * stand-in that counts its mounts and unmounts by session (a useEffect cleanup counter), and the
 * chat overlay one that counts the same by session. Opening terminal tabs into one workspace, or
 * placing a new workspace tile beside it, must unmount nothing in the other tiles.
 */
import { act, cleanup, render } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  mounts: {} as Record<string, number>,
  unmounts: {} as Record<string, number>,
  chatMounts: {} as Record<string, number>,
  chatUnmounts: {} as Record<string, number>,
}));

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: () => Promise.resolve(true) }));
vi.mock("@/shared/lib/tiles-bottom-slot", () => ({ tilesBottomSlotEnabled: async () => false }));
vi.mock("@/shared/lib/tiles-main-workspace", () => ({
  tilesMainWorkspaceEnabled: async () => false,
}));
vi.mock(
  "@/components/ui/resizable",
  async () => (await import("@/shared/tiling/tile-host.test-util")).resizableMock,
);
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => {}),
  emit: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  sessionsRunningProcesses: vi.fn((ids: string[]) =>
    Promise.resolve(ids.map(() => ({ foreground: null, background: [] }))),
  ),
}));
vi.mock("@/features/inbox/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/inbox/api")>()),
  loadInboxSessions: () => new Promise(() => {}),
}));
vi.mock("@/features/viewer/components/source-editor-inset", () => ({
  WorktreeEditorSurface: () => null,
}));
vi.mock("@/features/viewer/components/source-diff-overlay", () => ({
  SourceDiffOverlay: () => null,
}));
vi.mock("@/features/dashboard/components/markdown-viewer", () => ({ MarkdownViewer: () => null }));
vi.mock("@/shared/lib/pipeline-graph/use-story-details", () => ({
  useStoryDetails: vi.fn(() => ({ data: { title: null, storyText: "" }, loading: false })),
}));
// The pane: a stateful stand-in that counts its mounts and unmounts by session.
vi.mock("@/features/viewer/components/shell-terminal-panel", async () => {
  const { useEffect } = await import("react");
  return {
    ShellTerminalPanel: ({ sessionId }: { sessionId: string }) => {
      useEffect(() => {
        h.mounts[sessionId] = (h.mounts[sessionId] ?? 0) + 1;
        return () => {
          h.unmounts[sessionId] = (h.unmounts[sessionId] ?? 0) + 1;
        };
      }, [sessionId]);
      return <div data-pane-session={sessionId} />;
    },
  };
});
vi.mock("@/features/inbox/components/chat-overlay", async () => {
  const { useEffect } = await import("react");
  return {
    ChatOverlay: ({ sessionId }: { sessionId: string }) => {
      useEffect(() => {
        h.chatMounts[sessionId] = (h.chatMounts[sessionId] ?? 0) + 1;
        return () => {
          h.chatUnmounts[sessionId] = (h.chatUnmounts[sessionId] ?? 0) + 1;
        };
      }, [sessionId]);
      return <div data-chat-session={sessionId} />;
    },
  };
});

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";

import { TileHostMount } from "./tile-host-mount";

installTerminalLayoutHarness();

const TEAM = "acme:alpha";
const s = () => useViewerStore.getState();
const flush = () => act(async () => new Promise((r) => setTimeout(r, 20)));

function addWorkspace(id: string, tabs: string[]) {
  useViewerStore.setState((st) => ({
    workspaces: {
      ...st.workspaces,
      [TEAM]: [
        ...(st.workspaces[TEAM] ?? []),
        { id, kind: "generic", cwd: `/${id}`, status: "ready" },
      ],
    },
  }));
  seedTerminalTabs(TEAM, id, tabs, { active: tabs[0] });
}

beforeEach(() => {
  h.mounts = {};
  h.unmounts = {};
  h.chatMounts = {};
  h.chatUnmounts = {};
  useOrgStore.setState({
    orgs: [{ slug: "acme", org_root: "/orgs/acme", teams: [{ name: "alpha" }] }] as never,
    activeOrgSlug: "acme",
    activeTeamName: "alpha",
  });
  useViewerStore.setState({
    openedTeams: [TEAM],
    workspaces: {},
    activeWorkspace: { [TEAM]: "w1" },
    softClosedWorkspaces: {},
    foregroundLayout: {
      [TEAM]: {
        sizes: [],
        direction: "row",
        preset: "custom",
        root: {
          kind: "split",
          axis: "row",
          children: [
            { kind: "leaf", id: "w1" },
            { kind: "leaf", id: "w2" },
          ],
          sizes: [50, 50],
        },
      },
    },
    terminalVisible: true,
    stateLoaded: true,
  } as never);
  s().applyLayout({ kind: "tiles", on: true });
  addWorkspace("w1", ["s-w1"]);
  addWorkspace("w2", ["s-w2"]);
  // w2's shell is an agent whose chat shows over it.
  useAgentInboxRailStore.setState({ bySession: { "s-w2": { shown: true } } } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const panes = () =>
  [...document.querySelectorAll("[data-pane-session]")].map((el) =>
    el.getAttribute("data-pane-session"),
  );

describe("with tiles on, a change to one tile keeps every other tile's panes mounted", () => {
  it("opening terminal tabs into one workspace unmounts nothing in another tile", async () => {
    render(<TileHostMount teamKey={TEAM} />);
    await flush();
    expect(panes().sort()).toEqual(["s-w1", "s-w2"]);
    expect(h.mounts).toEqual({ "s-w1": 1, "s-w2": 1 });
    const w2Pane = document.querySelector('[data-pane-session="s-w2"]');

    act(() => {
      for (const id of ["t1", "t2", "t3", "t4"]) seedTerminalTabs(TEAM, "w1", [id], { active: id });
    });
    await flush();

    expect(h.unmounts["s-w2"] ?? 0).toBe(0);
    expect(h.mounts["s-w2"]).toBe(1);
    expect(document.querySelector('[data-pane-session="s-w2"]')).toBe(w2Pane);
    expect(h.chatMounts["s-w2"]).toBe(1);
    expect(h.chatUnmounts["s-w2"] ?? 0).toBe(0);
  });

  it("placing a new workspace tile beside one unmounts nothing in the others", async () => {
    render(<TileHostMount teamKey={TEAM} />);
    await flush();
    const w1Pane = document.querySelector('[data-pane-session="s-w1"]');
    const w2Pane = document.querySelector('[data-pane-session="s-w2"]');

    act(() => {
      addWorkspace("w3", ["s-w3"]);
      s().placeWorkspaceTile(TEAM, "w3", {
        targetWorkspaceId: "w2",
        axis: "column",
        side: "after",
      });
    });
    await flush();

    expect(panes().sort()).toEqual(["s-w1", "s-w2", "s-w3"]);
    expect(h.unmounts).toEqual({});
    expect(h.mounts).toEqual({ "s-w1": 1, "s-w2": 1, "s-w3": 1 });
    expect(document.querySelector('[data-pane-session="s-w1"]')).toBe(w1Pane);
    expect(document.querySelector('[data-pane-session="s-w2"]')).toBe(w2Pane);
    expect(h.chatMounts["s-w2"]).toBe(1);
    expect(h.chatUnmounts["s-w2"] ?? 0).toBe(0);

    // Closing it again leaves the others as they were.
    await act(async () => {
      await s().closeWorkspace(TEAM, "w3");
    });
    await flush();
    expect(panes().sort()).toEqual(["s-w1", "s-w2"]);
    expect(h.unmounts).toEqual({ "s-w3": 1 });
    expect(document.querySelector('[data-pane-session="s-w1"]')).toBe(w1Pane);
    expect(document.querySelector('[data-pane-session="s-w2"]')).toBe(w2Pane);
    expect(h.chatMounts["s-w2"]).toBe(1);
    expect(h.chatUnmounts["s-w2"] ?? 0).toBe(0);
  });
});
