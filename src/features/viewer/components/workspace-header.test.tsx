// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { StoryWorktreeRow } from "@/features/git-sync/lib/use-story-worktrees";

const hub = vi.hoisted(() => ({ rows: [] as unknown[] }));
const worktrees = vi.hoisted(() => ({ rows: [] as unknown[] }));
const file = vi.hoisted(() => ({
  text: "---\nstatus: in-progress\ntitle: Pins per window\n---\n",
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
vi.mock("@/features/git-sync/lib/use-story-worktrees", () => ({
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
vi.mock("../lib/tile-key-actions", () => ({ openKeyInTiles: acts.open }));
vi.mock("../lib/story-workspace-app", () => ({ closeAndKeepInApp: acts.close }));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  readFile: async () => file.text,
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import type { Workspace } from "@/shared/stores/viewer-store";

import { sampleDayRows } from "../lib/story-workspace.test-util";
import { WorkspaceHeader } from "./workspace-header";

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

  it("shows the story's own team and its threads under ⋯", async () => {
    await renderHeader();
    const more = screen.getByTestId("workspace-header-more");
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    await act(async () => {});
    expect((await screen.findByTestId("workspace-header-team")).textContent).toBe("Team: delivery");
    expect(screen.getByText("Story threads (2)")).toBeTruthy();
  });
});
