// SPDX-License-Identifier: MIT
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles: vi.fn(() => true),
}));
vi.mock("@/features/agents/lib/launch-sheet", async (original) => ({
  ...(await original<typeof import("@/features/agents/lib/launch-sheet")>()),
  openLaunchSheet: vi.fn(),
}));
vi.mock("@/features/weft/lib/open-fresh-agent", () => ({ startAgentInTeam: vi.fn() }));
const launch = vi.hoisted(() => ({ agents: [] as { agentKey: string; name: string }[] }));
vi.mock("@/features/story-launch/use-story-agent-launch", () => ({
  useStoryAgentLaunch: () => ({ agents: launch.agents, launch: () => {} }),
}));
const reopen = vi.hoisted(() => vi.fn());
vi.mock("@/shared/lib/shortcuts/registry", async (original) => {
  const real = await original<typeof import("@/shared/lib/shortcuts/registry")>();
  return {
    ...real,
    findShortcutAction: (id: string) =>
      id === "viewer.reopen-closed-tab"
        ? { ...real.findShortcutAction(id)!, run: reopen }
        : real.findShortcutAction(id),
  };
});

import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { agentKeyOfHandle } from "@/features/viewer/lib/session-of-agent-key";
import { storyPageKey } from "@/features/viewer/lib/story-workspace";
import { openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { startAgentInTeam } from "@/features/weft/lib/open-fresh-agent";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useUiStore } from "@/shared/stores/ui-store";
import type { SessionListRow } from "@/tauri/commands";

import { EmptyWorkspaceCell, NoLeadAgentCell } from "./empty-workspace-cell";

const TEAM = "acme:delivery";
const STORY = "DEMO-7";
const FILE = "/stories/DEMO-7.md";

const row = (handle: string, story: string, state: SessionListRow["state"] = "running") =>
  ({ handle, sessionId: handle, story, state, launchedBy: null }) as unknown as SessionListRow;

const LEAD = "_worker/acme/delivery/lead";
const HELPER = "_worker/acme/design/helper";

function seed(rows: SessionListRow[]) {
  act(() => useInboxSessionsStore.setState({ sessions: rows }));
}

beforeEach(() => {
  vi.mocked(openKeyInTiles).mockClear();
  vi.mocked(openLaunchSheet).mockClear();
  vi.mocked(startAgentInTeam).mockClear();
  reopen.mockClear();
  launch.agents = [];
  useInboxSessionsStore.setState({ sessions: [] });
});

const cell = () => <EmptyWorkspaceCell teamKey={TEAM} storyId={STORY} storyFilePath={FILE} />;

describe("the empty workspace cell", () => {
  it("says the workspace is empty and its agents keep running, Show agents (N) first", () => {
    seed([
      row(LEAD, STORY),
      row(HELPER, STORY),
      row("_worker/acme/delivery/gone", STORY, "exited"),
      row("_worker/acme/delivery/other", "DEMO-8"),
    ]);
    render(cell());
    expect(screen.getByText("This workspace is empty.")).toBeVisible();
    expect(screen.getByText("Every tile is closed. Its agents keep running.")).toBeVisible();
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Show agents (2)",
      "Open story page",
      "More",
    ]);
  });

  it("Show agents mounts this story's agent tiles, other teams' included, and nothing else", async () => {
    seed([row(LEAD, STORY), row(HELPER, STORY), row("_worker/acme/delivery/other", "DEMO-8")]);
    const commits: string[] = [];
    render(
      <>
        {cell()}
        <Profiler id="existing" onRender={(id) => commits.push(id)}>
          <div data-testid="existing-tile" />
        </Profiler>
      </>,
    );
    const node = screen.getByTestId("existing-tile");
    commits.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Show agents (2)" }));
    await waitFor(() => expect(openKeyInTiles).toHaveBeenCalledTimes(2));
    expect(vi.mocked(openKeyInTiles).mock.calls.map((c) => c[1])).toEqual([
      agentKeyOfHandle(LEAD),
      agentKeyOfHandle(HELPER),
    ]);
    expect(screen.getByTestId("existing-tile")).toBe(node);
    expect(commits).toHaveLength(0);
  });

  it("with no agent running the primary is Start story lead, on the team's story lead", async () => {
    launch.agents = [
      { agentKey: "acme/delivery/dev", name: "dev" },
      { agentKey: "acme/delivery/story-lead", name: "story-lead" },
    ];
    seed([row(LEAD, STORY, "exited")]);
    render(cell());
    expect(screen.getByText("Every tile is closed.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Start story lead" }));
    await waitFor(() => expect(openLaunchSheet).toHaveBeenCalledTimes(1));
    expect(vi.mocked(openLaunchSheet).mock.calls[0][0]).toMatchObject({
      teamKey: TEAM,
      agentKey: "acme/delivery/story-lead",
      storyId: STORY,
    });
  });

  it("Start story lead opens the plain launch sheet when the team has no story lead", async () => {
    launch.agents = [{ agentKey: "acme/delivery/dev", name: "dev" }];
    render(cell());
    fireEvent.click(screen.getByRole("button", { name: "Start story lead" }));
    await waitFor(() => expect(openLaunchSheet).toHaveBeenCalledTimes(1));
    expect(vi.mocked(openLaunchSheet).mock.calls[0][0]).not.toHaveProperty("agentKey");
  });

  it("Open story page opens the story page tile", async () => {
    render(cell());
    fireEvent.click(screen.getByRole("button", { name: "Open story page" }));
    await waitFor(() => expect(openKeyInTiles).toHaveBeenCalledWith(TEAM, storyPageKey(STORY)));
  });

  it("More holds Reopen closed tile ⇧⌘T, which runs that shortcut's action", async () => {
    render(cell());
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: /Reopen closed tile/ });
    expect(item).toHaveTextContent(formatKeystrokeDisplay("CmdOrCtrl+Shift+T"));
    fireEvent.click(item);
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
  });
});

describe("the agent cell of a story with no story lead", () => {
  it("keeps the CLI empty state's actions: Start an agent, then Open workspace", async () => {
    render(<NoLeadAgentCell teamKey={TEAM} />);
    expect(screen.getByTestId("terminal-empty-state")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open workspace" }));
    await waitFor(() => expect(useUiStore.getState().workspacePaletteOpen).toBe(true));
    const start = screen.getByRole("button", { name: "Start an agent" });
    if (!(start as HTMLButtonElement).disabled) {
      fireEvent.click(start);
      await waitFor(() => expect(startAgentInTeam).toHaveBeenCalledTimes(1));
    }
    expect(screen.queryByText(/Ask .* to start one/)).toBeNull();
  });
});

describe("the workspace cell in a tile", () => {
  it("shows the no-lead agent cell for a story with no lead and no terminal, else the body", async () => {
    const { WorkspaceLeafBody } =
      await import("@/features/viewer/components/workspace-terminal-panels");
    const { useViewerStore } = await import("@/shared/stores/viewer-store");
    const ws = {
      id: "story:DEMO-7",
      kind: "story" as const,
      cwd: "/wt/DEMO-7",
      status: "ready" as const,
      storyId: STORY,
      storyFilePath: FILE,
    };
    useViewerStore.setState({ workspaces: { [TEAM]: [ws] } });
    const context = { visible: true, reportLoading: () => {} };
    const view = render(<WorkspaceLeafBody teamKey={TEAM} workspaceId={ws.id} context={context} />);
    expect(screen.getByTestId("terminal-empty-state")).toBeInTheDocument();
    seed([row(LEAD, STORY)]);
    expect(screen.queryByTestId("terminal-empty-state")).toBeNull();
    view.unmount();
  });
});
