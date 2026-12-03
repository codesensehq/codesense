// SPDX-License-Identifier: MIT
/**
 * A terminal tab's body in a tile: its one terminal, attached to the tab's session, with no
 * caption, parked while its tile is hidden. The workspace body around it is unchanged.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup } from "@/test-utils";
import { DndContext } from "@dnd-kit/core";

const slots = vi.hoisted(() => ({ active: {} as Record<string, boolean[]> }));

vi.mock("@/shared/terminal/terminal-slot", () => ({
  TerminalSlot: ({ sessionId, active }: { sessionId: string; active: boolean }) => {
    (slots.active[sessionId] ??= []).push(active);
    return <div data-slot={sessionId} data-active={String(active)} />;
  },
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  listMachines: vi.fn().mockResolvedValue([]),
  agentReadInbox: vi.fn().mockResolvedValue({ messages: [], humanUnread: 0 }),
  sessionsRunningProcesses: vi.fn(async (ids: string[]) =>
    ids.map(() => ({ foreground: null, background: [] })),
  ),
  sessionCwd: vi.fn().mockResolvedValue(null),
}));
vi.mock("./source-editor-inset", () => ({ WorktreeEditorSurface: () => null }));
vi.mock("@/features/inbox/components/chat-overlay", () => ({
  ChatOverlay: (p: {
    sessionId: string;
    story?: { workspace: { id: string }; teamKey: string; repoPath?: string };
  }) => (
    <div
      data-testid={`mock-chat-${p.sessionId}`}
      data-story={p.story?.workspace.id ?? ""}
      data-story-team={p.story?.teamKey ?? ""}
      data-story-repo={p.story?.repoPath ?? ""}
    />
  ),
}));
vi.mock("@/features/dashboard/components/markdown-viewer", () => ({ MarkdownViewer: () => null }));
vi.mock("@/shared/lib/pipeline-graph/use-story-details", () => ({
  useStoryDetails: vi.fn(() => ({ data: { title: null, storyText: "" }, loading: false })),
}));

import {
  selectActiveTerminalTab,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { __setHostDrawsWorkspaceLeavesForTest } from "@/shared/tiling/terminal-tile-window";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";
import { terminalLayoutSourceMock as host } from "@/test/terminal-layout-source-mock";
import {
  TerminalTabBody,
  WorkspaceLeafBody,
  WorkspaceTerminalPanels,
} from "./workspace-terminal-panels";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const W = "w1";
const shown = { visible: true, reportLoading: () => {} };
const hidden = { visible: false, reportLoading: () => {} };
const s = () => useViewerStore.getState();

beforeEach(() => {
  __setHostDrawsWorkspaceLeavesForTest(true);
  slots.active = {};
  useTileCellTabs.setState({ byTeam: {} });
  useViewerStore.setState({
    foregroundLayout: {},
    activeWorkspace: { [TEAM]: W },
    terminalVisible: true,
    workspaces: { [TEAM]: [{ id: W, kind: "generic", cwd: "/w", status: "ready" }] },
  });
  seedTerminalTabs(TEAM, W, ["sid-a", "sid-b"]);
  s().applyLayout({ kind: "tiles", on: true });
});

afterEach(() => {
  __setHostDrawsWorkspaceLeavesForTest(false);
  cleanup();
  vi.restoreAllMocks();
});

const settle = () => new Promise((r) => setTimeout(r, 0));

/** Moves `sid-a` into a new tile of its own key, as opening it in a tile does. */
async function tileA() {
  expect(s().moveTerminalTabToTile(TEAM, "sid-a", "sid-a")).toBe(true);
  await settle();
}

describe("TerminalTabBody", () => {
  it("mounts one terminal for its tab, with no caption", async () => {
    await tileA();
    const { container } = render(<TerminalTabBody teamKey={TEAM} tabId="sid-a" context={shown} />);
    expect(
      [...container.querySelectorAll("[data-slot]")].map((el) => el.getAttribute("data-slot")),
    ).toEqual(["sid-a"]);
    expect(container.querySelector('[data-slot="sid-a"]')!.getAttribute("data-active")).toBe(
      "true",
    );
    expect(container.querySelector('[data-testid^="terminal-grid-caption"]')).toBeNull();
  });

  it("parks its terminal while its tile is hidden", async () => {
    await tileA();
    const { container } = render(<TerminalTabBody teamKey={TEAM} tabId="sid-a" context={hidden} />);
    expect(container.querySelector('[data-slot="sid-a"]')!.getAttribute("data-active")).toBe(
      "false",
    );
    expect(slots.active["sid-a"]).not.toContain(true);
  });

  it("keeps its terminal when its home is soft-closed by the move", async () => {
    useViewerStore.setState({
      workspaces: {
        [TEAM]: [
          { id: W, kind: "generic", cwd: "/w", status: "ready" },
          { id: "w2", kind: "generic", cwd: "/w2", status: "ready" },
        ],
      },
    });
    seedTerminalTabs(TEAM, "w2", ["sid-only"]);
    expect(s().moveTerminalTabToTile(TEAM, "sid-only", "sid-only")).toBe(true);
    await settle();
    expect(s().workspaces[TEAM]?.some((w) => w.id === "w2")).toBe(false);
    const { container } = render(
      <TerminalTabBody teamKey={TEAM} tabId="sid-only" context={shown} />,
    );
    expect(container.querySelector('[data-slot="sid-only"]')).not.toBeNull();
    // Its minimized home ended, the tiled tab kept running: it still shows, with no record.
    s().killTerminalsForSoftClosedWorkspace(TEAM, "w2");
    await settle();
    expect(s().softClosedWorkspaces[TEAM]?.w2).toBeUndefined();
    expect(container.querySelector('[data-slot="sid-only"]')).not.toBeNull();
  });

  it("renders nothing for a tab its strip still shows, so it is never in two places", async () => {
    const { container } = render(<TerminalTabBody teamKey={TEAM} tabId="sid-a" context={shown} />);
    expect(container.querySelector("[data-slot]")).toBeNull();
    // A move whose tag call fails leaves it on the strip, and the tile empty.
    vi.spyOn(host, "terminalSetTags").mockRejectedValueOnce(new Error("host gone"));
    s().moveTerminalTabToTile(TEAM, "sid-a", "sid-a");
    await settle();
    expect(container.querySelector("[data-slot]")).toBeNull();
    await tileA();
    expect(container.querySelector('[data-slot="sid-a"]')).not.toBeNull();
  });

  it("renders nothing for a session no workspace holds", () => {
    const { container } = render(
      <TerminalTabBody teamKey={TEAM} tabId="sid-gone" context={shown} />,
    );
    expect(container.querySelector("[data-slot]")).toBeNull();
  });
});

describe("TerminalTabBody: an agent tile's chat", () => {
  const home = (ws: Partial<Workspace>) =>
    useViewerStore.setState({
      workspaces: { [TEAM]: [{ id: W, kind: "generic", cwd: "/w", status: "ready", ...ws }] },
    });
  beforeEach(() =>
    useAgentStateStore.setState({
      bySession: {},
      activityBySession: {},
      exitBySession: {},
      processAgentBySession: { "sid-a": "claude" },
    }),
  );

  it.each([
    ["story", { storyFilePath: "/w/story.md" }],
    ["epic", { epicDocPath: "/w/README.md" }],
  ] as const)(
    "a %s home pins its story, read from the home's repo in the home's team",
    async (kind, doc) => {
      home({ kind, sourceRepoSlug: "acme/app", ...doc });
      await tileA();
      // The tile's own team key is not the home's: the story is read where the home lives.
      const { findByTestId } = render(
        <TerminalTabBody teamKey="acme:elsewhere" tabId="sid-a" context={shown} chatShown />,
      );
      const chat = await findByTestId("mock-chat-sid-a");
      expect(chat).toHaveAttribute("data-story", W);
      expect(chat).toHaveAttribute("data-story-team", TEAM);
      expect(chat).toHaveAttribute("data-story-repo", "workspace:acme:default:acme/app");
    },
  );

  it("a generic home pins no story", async () => {
    await tileA();
    const { findByTestId } = render(
      <TerminalTabBody teamKey={TEAM} tabId="sid-a" context={shown} chatShown />,
    );
    expect(await findByTestId("mock-chat-sid-a")).toHaveAttribute("data-story", "");
  });

  it("a hidden tile mounts no chat; shown again, its chat mounts", async () => {
    home({ kind: "story", storyFilePath: "/w/story.md" });
    await tileA();
    const { container, rerender, findByTestId } = render(
      <TerminalTabBody teamKey={TEAM} tabId="sid-a" context={hidden} chatShown />,
    );
    await settle();
    expect(container.querySelector('[data-testid="mock-chat-sid-a"]')).toBeNull();
    rerender(<TerminalTabBody teamKey={TEAM} tabId="sid-a" context={shown} chatShown />);
    expect(await findByTestId("mock-chat-sid-a")).toBeInTheDocument();
  });
});

describe("WorkspaceLeafBody", () => {
  const captions = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>('[data-testid^="terminal-grid-caption-status-"]')]
      .filter((el) => el.closest('[style*="display: none"]') === null)
      .map((el) => el.dataset.testid!.replace("terminal-grid-caption-status-", ""));

  it("shows its active terminal under the tile's tab bar, with no caption naming it again", () => {
    const { container } = render(
      <DndContext>
        <WorkspaceLeafBody teamKey={TEAM} workspaceId={W} context={shown} />
      </DndContext>,
    );
    const active = selectActiveTerminalTab(s(), TEAM, W);
    expect(container.querySelector(`[data-slot="${active}"]`)).not.toBeNull();
    expect(container.querySelector('[data-testid^="terminal-grid-caption"]')).toBeNull();
  });

  it("keeps a caption on each cell of its grid", async () => {
    s().setTabGridPreset(TEAM, W, "rows");
    await settle();
    const { container } = render(
      <DndContext>
        <WorkspaceLeafBody teamKey={TEAM} workspaceId={W} context={shown} />
      </DndContext>,
    );
    expect(captions(container).sort()).toEqual(["sid-a", "sid-b"]);
  });
});

describe("WorkspaceTerminalBody, flag off", () => {
  it("shows its active tab with its caption, as before", () => {
    s().applyLayout({ kind: "tiles", on: false });
    const { container } = render(
      <DndContext>
        <WorkspaceTerminalPanels teamKey={TEAM} repoPath="/repo" />
      </DndContext>,
    );
    const active = selectActiveTerminalTab(s(), TEAM, W);
    expect(active).toBeDefined();
    expect(container.querySelector(`[data-slot="${active}"]`)).not.toBeNull();
    expect(
      container.querySelector(`[data-testid="terminal-grid-caption-${active}"]`),
    ).not.toBeNull();
  });
});
