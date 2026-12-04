// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoryWorktreeRow } from "@/features/git-sync/lib/use-story-worktrees";

const hub = vi.hoisted(() => ({ rows: [] as unknown[] }));
const worktrees = vi.hoisted(() => ({ rows: [] as unknown[] }));
const file = vi.hoisted(() => ({
  text: "---\nstatus: in-progress\ntitle: Pins per window\n---\n",
}));
const reads = vi.hoisted(() => ({
  totals: null as unknown,
  record: null as unknown,
  lead: null as unknown,
}));
const acts = vi.hoisted(() => ({
  open: vi.fn(() => true),
  goTo: vi.fn(async () => true),
  close: vi.fn(),
}));

vi.mock("@/features/dashboard/lib/live-hub", () => ({
  liveHub: {
    watch: (_topic: string, _key: string, cb: (s: { snapshot: unknown[] }) => void) => {
      cb({ snapshot: hub.rows });
      return () => {};
    },
  },
}));
vi.mock("@/features/git-sync/lib/use-story-worktrees", async (orig) => ({
  ...(await orig<typeof import("@/features/git-sync/lib/use-story-worktrees")>()),
  useStoryWorktrees: () => ({ rows: worktrees.rows, stale: false, error: null }),
}));
vi.mock("@/features/inbox/actions", () => ({ goToSession: acts.goTo }));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (orig) => ({
  ...(await orig<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("@/features/workspace-chat/hooks/use-workspace-chat", () => ({
  useWorkspaceChat: () => ({ messages: [{}, {}] }),
}));
vi.mock("@/features/workspace-chat/hooks/use-room-unread-for-you", () => ({
  useRoomUnreadForYou: () => 0,
}));
// Every agent has a tile, so ⋯ holds no "not in this workspace" row.
vi.mock("../lib/tile-key-actions", async (orig) => ({
  ...(await orig<typeof import("../lib/tile-key-actions")>()),
  openKeyInTiles: acts.open,
  isKeyInTiles: () => true,
}));
vi.mock("../lib/story-workspace-app", () => ({ closeAndKeepInApp: acts.close }));
const party = vi.hoisted(() => ({ chat: vi.fn() }));
vi.mock("../lib/open-party-tab", () => ({ openPartyChat: party.chat }));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  readFile: async () => file.text,
  storyTotals: async () => reads.totals,
  sessionRecord: async () => reads.record,
}));
vi.mock("@/features/git-sync/lib/publish-set-source", async (orig) => ({
  ...(await orig<typeof import("@/features/git-sync/lib/publish-set-source")>()),
  getLeadDiff: async () => reads.lead,
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { sampleDayRows } from "../lib/story-workspace.test-util";
import { StoryWorkspaceHeader, WorkspaceHeader } from "./workspace-header";

const TEAM = "acme:delivery";
const WS = { id: "ws-431", kind: "story", storyId: "431", storyFilePath: "/c/431.md" } as Workspace;
const wt = (count: number): StoryWorktreeRow => ({
  key: "context:wt-431",
  kind: "context",
  branch: "ctx/431",
  path: "/ctx/431",
  machine: null,
  state: null,
  count,
  error: null,
});

async function renderHeader() {
  render(<WorkspaceHeader teamKey={TEAM} workspace={WS} storyId="431" />);
  await act(async () => {});
}

beforeEach(() => {
  vi.clearAllMocks();
  hub.rows = [];
  reads.totals = null;
  reads.record = null;
  reads.lead = null;
  worktrees.rows = [];
  file.text = "---\nstatus: in-progress\ntitle: Pins per window\n---\n";
  useInboxSessionsStore.setState({ sessions: sampleDayRows() });
});

describe("WorkspaceHeader", () => {
  it("is the Workspace header toolbar with the chain, id, title and stage", async () => {
    await renderHeader();
    expect(screen.getByRole("toolbar", { name: "Workspace header" })).toBeTruthy();
    expect(screen.getByTestId("workspace-header-chain").textContent).toBe(
      "Sprint 3 lead › story lead",
    );
    expect(screen.getByTestId("workspace-header-id").textContent).toBe("431");
    expect(screen.getByTestId("workspace-header-title").textContent).toBe("Pins per window");
    expect(screen.getByTestId("workspace-header-stage").textContent).toBe("in-progress");
  });

  it("reads no story lead when no session works on the story", async () => {
    useInboxSessionsStore.setState({ sessions: [] });
    await renderHeader();
    expect(screen.getByTestId("workspace-header-chain").textContent).toBe("no story lead");
  });

  it("shows the needs chip with Answer only while something about the story waits", async () => {
    await renderHeader();
    expect(screen.queryByTestId("workspace-header-needs")).toBeNull();
  });

  it("answers the story's waiting item", async () => {
    hub.rows = [
      { id: "q", kind: "question", session: "tab-story-431", question: "pins per window?" },
      { id: "m", kind: "merge", session: "tab-story-418", summary: "merge #1291?" },
    ];
    await renderHeader();
    const chip = screen.getByTestId("workspace-header-needs");
    expect(chip.textContent).toContain("1 question: pins per window?");
    fireEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(acts.goTo).toHaveBeenCalledWith("_worker/acme/delivery/story-431");
  });

  const states: [string, StoryWorktreeRow[], string, string, boolean][] = [
    ["(a) changes", [wt(12)], "in-progress", "Diff · 12", true],
    ["(b) a clean worktree", [wt(0)], "in-progress", "Diff", false],
    ["(d) merged", [wt(3)], "done", "Diff · merged", true],
    ["(e) no worktree", [], "in-progress", "No worktree yet", false],
  ];
  it.each(states)("Diff %s", async (_name, rows, stage, label, live) => {
    worktrees.rows = rows;
    file.text = `---\nstatus: ${stage}\n---\n`;
    await renderHeader();
    const diff = screen.getByTestId("workspace-header-diff");
    expect(diff.textContent).toBe(label);
    expect(diff.getAttribute("aria-disabled")).toBe(live ? null : "true");
    expect(diff.getAttribute("title")).toBeTruthy();
    fireEvent.click(diff);
    if (live) expect(acts.open).toHaveBeenCalledWith(TEAM, "diff:context:wt-431");
    else expect(acts.open).not.toHaveBeenCalled();
  });

  it("Diff (c) the lead's worktree with nothing for this story, read through its work item", async () => {
    reads.record = { workItem: "wi_00000000000000a1" };
    reads.lead = {
      workItem: "wi_00000000000000a1",
      lead: null,
      branches: [
        {
          worktree: "w",
          branch: "b",
          story: "sprint-3",
          own: true,
          deleted: false,
          error: null,
          files: [],
        },
      ],
    };
    await renderHeader();
    await act(async () => {});
    const diff = screen.getByTestId("workspace-header-diff");
    expect(diff.getAttribute("data-state")).toBe("lead-only");
    expect(diff.textContent).toBe("Diff");
    expect(diff.getAttribute("aria-disabled")).toBe("true");
  });

  it("Diff stays No worktree yet when the lead's record names no work item", async () => {
    reads.record = { workItem: null };
    await renderHeader();
    await act(async () => {});
    expect(screen.getByTestId("workspace-header-diff").getAttribute("data-state")).toBe("none");
  });

  it("reads the merged line's PR, span and cost from the story's totals", async () => {
    file.text = "---\nstatus: done\n---\n";
    reads.totals = {
      stories: {
        "431": {
          totals: { wallMs: 9 * 86_400_000, costUsd: 45.4 },
          firstActivityAt: 1_000_000,
          mergedAt: 1_000_000 + 3 * 86_400_000,
          prs: [{ number: 553 }],
        },
      },
    };
    await renderHeader();
    await act(async () => {});
    expect(screen.getByTestId("workspace-header-merged").textContent).toBe(
      "Merged in #553 after 3d, $45.40",
    );
  });

  it("names the agents closing ends before anything is refused", async () => {
    file.text = "---\nstatus: done\n---\n";
    await renderHeader();
    expect(screen.getByTestId("workspace-header-closing-ends").textContent).toBe(
      "Closing ends 431 story lead, ux, design, architect",
    );
    expect(acts.close).not.toHaveBeenCalled();
  });

  it("says why a merged close did not close when the agent list is unloaded", async () => {
    file.text = "---\nstatus: done\n---\n";
    acts.close.mockResolvedValueOnce({ closed: false, reason: "sessionsUnknown" });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close and keep the workspace" }));
    });
    expect(screen.getByTestId("workspace-header-close-error").textContent).toContain(
      "hasn't loaded",
    );
  });

  it("names an agent that would not end", async () => {
    file.text = "---\nstatus: done\n---\n";
    acts.close.mockResolvedValueOnce({
      closed: false,
      reason: "notEnded",
      ended: [],
      failed: [{ handle: "_worker/acme/delivery/story-431", name: "431 story lead", error: "x" }],
    });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close and keep the workspace" }));
    });
    expect(screen.getByTestId("workspace-header-close-error").textContent).toBe(
      "Couldn't end 431 story lead; the workspace stays open.",
    );
  });

  it("reads Done and offers Close and keep once merged", async () => {
    file.text = '---\nstatus: done\npr: "#12"\n---\n';
    acts.close.mockResolvedValue({ closed: true, ended: [] });
    await renderHeader();
    expect(screen.getByTestId("workspace-header-stage").textContent).toBe("Done");
    expect(screen.getByTestId("workspace-header-merged").textContent).toBe("Merged in #12");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close and keep the workspace" }));
    });
    expect(acts.close).toHaveBeenCalledWith(TEAM, "ws-431", "431", {
      merged: true,
      endBusy: false,
    });
  });

  it("names a working agent and asks before ending it", async () => {
    file.text = "---\nstatus: done\n---\n";
    acts.close.mockResolvedValueOnce({
      closed: false,
      reason: "busyAgent",
      busy: [{ handle: "_worker/acme/delivery/story-431", name: "431 story lead" }],
    });
    acts.close.mockResolvedValueOnce({ closed: true, ended: [] });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close and keep the workspace" }));
    });
    expect(screen.getByRole("button", { name: "Close when 431 story lead is done" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "End 431 story lead now" }));
    });
    expect(acts.close).toHaveBeenLastCalledWith(TEAM, "ws-431", "431", {
      merged: true,
      endBusy: true,
    });
  });

  it("closes when the working agent is done", async () => {
    file.text = "---\nstatus: done\n---\n";
    acts.close.mockResolvedValueOnce({
      closed: false,
      reason: "busyAgent",
      busy: [{ handle: "_worker/acme/delivery/story-431", name: "431 story lead" }],
    });
    acts.close.mockResolvedValue({ closed: true, ended: [] });
    await renderHeader();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close and keep the workspace" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Close when 431 story lead is done" }));
    expect(acts.close).toHaveBeenCalledTimes(1);
    await act(async () => {
      useInboxSessionsStore.setState({
        sessions: sampleDayRows().map((r) =>
          r.handle.endsWith("/story-431") ? { ...r, state: "idle" as const } : r,
        ),
      });
    });
    expect(acts.close).toHaveBeenCalledTimes(2);
    expect(acts.close).toHaveBeenLastCalledWith(TEAM, "ws-431", "431", {
      merged: true,
      endBusy: false,
    });
  });

  it("opens the story's own thread: the lead's tile, then its room in the chat's group pane", async () => {
    const openGroup = vi.spyOn(useAgentInboxRailStore.getState(), "openGroup");
    await renderHeader();
    fireEvent.pointerDown(screen.getByTestId("workspace-header-more"), {
      button: 0,
      pointerType: "mouse",
    });
    await act(async () => {});
    fireEvent.click(await screen.findByTestId("workspace-header-threads"));
    const lead = sampleDayRows().find((r) => r.handle === "_worker/acme/delivery/story-431")!;
    expect(acts.open).toHaveBeenCalledWith(TEAM, "agent:acme:delivery/story-431");
    expect(openGroup).toHaveBeenCalledWith(lead.sessionId, { show: true });
  });

  /** Opens ⋯ and returns its menu. */
  async function openMore() {
    fireEvent.pointerDown(screen.getByTestId("workspace-header-more"), {
      button: 0,
      pointerType: "mouse",
    });
    await act(async () => {});
    return screen.findByRole("menu");
  }

  /** A dimmed item: still in the arrow keys' order (no Radix `data-disabled`), `aria-disabled`,
   *  named by its label, its reason as visible text that also describes it. */
  function expectDimmed(item: HTMLElement, label: RegExp, reason: string) {
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.hasAttribute("data-disabled")).toBe(false);
    expect(item.textContent).toContain(reason);
    const described = document.getElementById(item.getAttribute("aria-describedby")!);
    expect(described?.textContent).toBe(reason);
    const labelled = document.getElementById(item.getAttribute("aria-labelledby")!);
    expect(labelled?.textContent).toMatch(label);
  }

  it("dims Story threads with its reason while no story lead is running, and selecting it does nothing", async () => {
    const openGroup = vi.spyOn(useAgentInboxRailStore.getState(), "openGroup");
    useInboxSessionsStore.setState({ sessions: [] });
    await renderHeader();
    await openMore();
    const item = await screen.findByTestId("workspace-header-threads");
    expectDimmed(item, /^Story threads \(\d+\)$/, "No story lead is running.");
    fireEvent.click(item);
    await act(async () => {});
    expect(openGroup).not.toHaveBeenCalled();
    expect(acts.open).not.toHaveBeenCalled();
    // The menu stays open on it.
    expect(screen.getByTestId("workspace-header-threads")).toBeTruthy();
  });

  it("offers Party chat under ⋯ once an agent has joined, opening the room as ⌥⌘G does", async () => {
    useInboxSessionsStore.setState({
      sessions: sampleDayRows().map((r) =>
        r.handle === "_worker/acme/delivery/story-431" ? { ...r, chatWorkspaceId: "story:431" } : r,
      ),
    });
    await renderHeader();
    await openMore();
    const item = await screen.findByTestId("workspace-header-party-chat");
    expect(item.getAttribute("aria-disabled")).toBeNull();
    expect(item.textContent).toMatch(/^Party chat/);
    fireEvent.click(item);
    await act(async () => {});
    expect(party.chat).toHaveBeenCalledWith(TEAM, WS);
    expect(screen.queryByTestId("workspace-header-party-chat")).toBeNull();
  });

  it("dims Party chat with its reason while no agent has joined, and the arrow keys still reach it", async () => {
    useInboxSessionsStore.setState({ sessions: [] });
    await renderHeader();
    await openMore();
    const item = await screen.findByTestId("workspace-header-party-chat");
    expectDimmed(item, /^Party chat/, "No agent has joined this workspace’s party chat yet.");
    // Arrow keys move through both dimmed items.
    const threads = screen.getByTestId("workspace-header-threads");
    threads.focus();
    fireEvent.keyDown(threads, { key: "ArrowDown" });
    await vi.waitFor(() => expect(document.activeElement).toBe(item));
    fireEvent.click(item);
    await act(async () => {});
    expect(party.chat).not.toHaveBeenCalled();
    expect(screen.getByTestId("workspace-header-party-chat")).toBeTruthy();
  });

  it("holds no Party button until an agent joins the room", async () => {
    await renderHeader();
    expect(screen.queryByTestId("workspace-header-party")).toBeNull();
  });

  it("shows Party after the spacer and before Diff once the lead holds a room", async () => {
    useInboxSessionsStore.setState({
      sessions: sampleDayRows().map((r) =>
        r.handle === "_worker/acme/delivery/story-431" ? { ...r, chatWorkspaceId: "story:431" } : r,
      ),
    });
    await renderHeader();
    const party = screen.getByTestId("workspace-header-party");
    expect(party.getAttribute("aria-label")).toBe("Party chat");
    const order = [...screen.getByTestId("workspace-header").children];
    const at = order.indexOf(party);
    expect(order[at - 1].className).toBe("ml-auto");
    expect(order[at + 1]).toBe(screen.getByTestId("workspace-header-diff"));
  });

  it("shows the story's own team and its threads under ⋯", async () => {
    await renderHeader();
    const more = screen.getByTestId("workspace-header-more");
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    await act(async () => {});
    expect((await screen.findByTestId("workspace-header-team")).textContent).toBe("Team: delivery");
    expect(screen.getByText("Story threads (2)")).toBeTruthy();
  });
});

describe("StoryWorkspaceHeader on a named workspace", () => {
  const NAMED = { id: "ws:bug-hunt", kind: "named", cwd: "/repo" } as Workspace;
  const show = (workspaces: Workspace[]) =>
    useViewerStore.setState({
      workspaces: { [TEAM]: workspaces },
      activeWorkspace: { [TEAM]: NAMED.id },
    });

  it("names itself from the start, and the Party button joins once someone is in its room", () => {
    useInboxSessionsStore.setState({ sessions: [] });
    show([NAMED]);
    render(<StoryWorkspaceHeader teamKey={TEAM} />);
    expect(screen.getByTestId("workspace-header-title").textContent).toBe("ws:bug-hunt");
    expect(screen.queryByTestId("workspace-header-party")).toBeNull();
    expect(screen.queryByTestId("workspace-header-story")).toBeNull();
    act(() =>
      useInboxSessionsStore.setState({
        sessions: sampleDayRows().map((r, i) =>
          i === 0 ? { ...r, story: undefined, chatWorkspaceId: NAMED.id } : r,
        ),
      }),
    );
    expect(screen.getByTestId("workspace-header-party")).toBeTruthy();
  });

  it("shows the story it is linked to", () => {
    useInboxSessionsStore.setState({ sessions: [] });
    show([{ ...NAMED, storyId: "431" }]);
    render(<StoryWorkspaceHeader teamKey={TEAM} />);
    expect(screen.getByTestId("workspace-header-story").textContent).toBe("431");
  });
});

describe("StoryWorkspaceHeader on a folder, epic or context worktree workspace", () => {
  const CONTEXT = {
    id: "cw_one",
    kind: "context",
    contextWorktreeId: "cw_one",
    contextWorktreeName: "Sprint",
    cwd: "/wt/one",
    storyId: "77",
  } as Workspace;
  const FOLDER = { id: "generic:/scratch", kind: "generic", cwd: "/scratch" } as Workspace;
  const EPIC = { id: "epic-e1", kind: "epic", cwd: "/wt/epic", storyId: "E1" } as Workspace;
  const inRoom = (room: string) =>
    useInboxSessionsStore.setState({
      sessions: sampleDayRows().map((r, i) => (i === 0 ? { ...r, chatWorkspaceId: room } : r)),
    });

  it.each([
    [CONTEXT, "generic:/wt/one"],
    [FOLDER, "generic:/scratch"],
    [EPIC, "generic:/wt/epic"],
  ])(
    "always draws its row, with Party once a session's room is the workspace's (%#)",
    (ws, room) => {
      useInboxSessionsStore.setState({ sessions: [] });
      useViewerStore.setState({ workspaces: { [TEAM]: [ws] }, activeWorkspace: { [TEAM]: ws.id } });
      render(<StoryWorkspaceHeader teamKey={TEAM} />);
      expect(screen.getByTestId("workspace-header-title")).toBeTruthy();
      expect(screen.queryByTestId("workspace-header-party")).toBeNull();
      // A story seat whose tab sits here chats in the workspace's room, not its story's.
      act(() => inRoom(room));
      expect(screen.getByTestId("workspace-header-party")).toBeTruthy();
      act(() => inRoom("generic:/elsewhere"));
      expect(screen.queryByTestId("workspace-header-party")).toBeNull();
      expect(screen.getByTestId("workspace-header")).toBeTruthy();
    },
  );

  it("draws no header for the Foreman's workspace", () => {
    const root = { id: "root", kind: "root" } as Workspace;
    useViewerStore.setState({
      workspaces: { [TEAM]: [root] },
      activeWorkspace: { [TEAM]: "root" },
    });
    render(<StoryWorkspaceHeader teamKey={TEAM} />);
    expect(screen.queryByTestId("workspace-header")).toBeNull();
  });
});
