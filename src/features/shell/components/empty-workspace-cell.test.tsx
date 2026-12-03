// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/shared/hooks/use-team-content-context", () => ({
  useTeamContentContext: () => ({ kind: "ready", source: { teamContentPath: "/c/delivery" } }),
}));
vi.mock("@/features/agents/lib/launch-sheet", async (original) => ({
  ...(await original<typeof import("@/features/agents/lib/launch-sheet")>()),
  openLaunchSheet: vi.fn(),
}));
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
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import type { SessionListRow } from "@/tauri/commands";

import { EmptyWorkspaceCell, keepRunningLine } from "./empty-workspace-cell";

const TEAM = "acme:delivery";
const STORY = "DEMO-7";
const FILE = "/stories/DEMO-7.md";

const row = (
  handle: string,
  story: string,
  state: SessionListRow["state"] = "running",
  launchedBy: string | null = null,
) => ({ handle, sessionId: handle, story, state, launchedBy }) as unknown as SessionListRow;

const LEAD = "_worker/acme/delivery/lead";
const HELPER = "_worker/acme/design/helper";

function seed(rows: SessionListRow[] | null) {
  act(() => useInboxSessionsStore.setState({ sessions: rows }));
}

beforeEach(() => {
  vi.mocked(openLaunchSheet).mockClear();
  reopen.mockClear();
  launch.agents = [];
  useInboxSessionsStore.setState({ sessions: [] });
});

const cell = () => <EmptyWorkspaceCell teamKey={TEAM} storyId={STORY} storyFilePath={FILE} />;

describe("the empty workspace cell", () => {
  it("says the workspace is empty and names the agents that keep running, Show agents (N) first", () => {
    seed([
      row(LEAD, STORY),
      row(HELPER, STORY, "running", LEAD),
      row("_worker/acme/delivery/gone", STORY, "exited"),
      row("_worker/acme/delivery/other", "DEMO-8"),
    ]);
    render(cell());
    expect(screen.getByText("This workspace is empty.")).toBeVisible();
    expect(
      screen.getByText("Every tile is closed. Its story lead and helper keep running."),
    ).toBeVisible();
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "Show agents (2)",
      "Open story page",
      "More",
    ]);
  });

  it("names one agent, or several, as the frame does", () => {
    expect(keepRunningLine(["story lead"])).toBe("Its story lead keeps running.");
    expect(keepRunningLine(["story lead", "ux", "design"])).toBe(
      "Its story lead, ux and design keep running.",
    );
  });

  it("before the session list is read offers neither primary, so nothing flashes", () => {
    act(() => useInboxSessionsStore.setState({ sessions: null }));
    render(cell());
    expect(screen.getByText("Every tile is closed.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Show agents|Start story lead/ })).toBeNull();
    seed([row(LEAD, STORY)]);
    expect(screen.getByRole("button", { name: "Show agents (1)" })).toBeVisible();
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

  it("More holds Reopen closed tile ⇧⌘T, which runs that shortcut's action", async () => {
    render(cell());
    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" });
    const item = await screen.findByRole("menuitem", { name: /Reopen closed tile/ });
    expect(item).toHaveTextContent(formatKeystrokeDisplay("CmdOrCtrl+Shift+T"));
    fireEvent.click(item);
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
  });
});
