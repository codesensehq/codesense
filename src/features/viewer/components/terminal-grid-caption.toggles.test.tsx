// SPDX-License-Identifier: MIT
import { openAgentInboxRail } from "@/features/viewer/stores/agent-inbox-rail-store";
import { AGENT_RUNTIMES, REGISTERED_AGENT_CLIS } from "@/shared/lib/agent-runtimes";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, act, cleanup, fireEvent, screen, waitFor } from "@/test-utils";

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => undefined),
  emit: vi.fn(),
}));

// SW-TP CAP-11 default: the prompt resolver answers no cwd so the caption
// falls back to tab.name for assertions that don't exercise the cwd path.
const NO_PROMPT = { cwd: null, home: null, git: null };
const sessionPromptMock = vi.fn().mockResolvedValue(NO_PROMPT);
const agentReadSessionsMock = vi.fn().mockResolvedValue([]);

vi.mock("@/features/inbox/api", async (original) => ({
  ...(await original<typeof import("@/features/inbox/api")>()),
  loadInboxSessions: () => agentReadSessionsMock(),
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  sessionsRunningProcesses: vi.fn().mockResolvedValue([{ foreground: null, background: [] }]),
  sessionPrompt: (ref: unknown) => sessionPromptMock(ref),
  agentReadSessions: () => agentReadSessionsMock(),
}));

// The tiles' open: it takes the doc when tiles are on, else today's open runs.
const tiles = vi.hoisted(() => ({ openFileInTiles: vi.fn((..._: unknown[]) => false) }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: tiles.openFileInTiles,
}));

// `useTabSourceRepo` is heavy — stub it per test so the capability gates are
// controllable without a real resolver.
const useTabSourceRepoMock = vi.fn();
vi.mock("@/features/viewer/hooks/use-tab-source-repo", () => ({
  useTabSourceRepo: (ws: unknown) => useTabSourceRepoMock(ws),
}));

import { TerminalGridCaption } from "./terminal-grid-caption";
import { InboxSplit } from "@/features/inbox/components/inbox-split";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useHeldOutputStore } from "@/features/viewer/stores/held-output-store";
import { projectSessionStatus, resetSessionProjection } from "@/test/session-projection-fixture";
import { stubResizeObserver } from "@/test/resize-observer-stub";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { resetSessionPrompts } from "@/features/viewer/hooks/use-session-prompt";
import { takeSourceDiffReturnFocus } from "./source-diff-return-focus";

const story = {
  id: "ws-story",
  kind: "story",
  cwd: "/w/story",
  status: "ready",
  storyFilePath: "/r/t1/stories/S-1.md",
} as const;
const epic = {
  id: "ws-epic",
  kind: "epic",
  cwd: "/w/epic",
  status: "ready",
  epicDocPath: "/r/t1/stories/e/README.md",
} as const;
const generic = { id: "ws-gen", kind: "generic", cwd: "/w/gen", status: "ready" } as const;

const tab = {
  id: "tab-a",
  sessionId: "sid-a",
  name: "barb",
  exit: null,
  origin: null,
};

function mountFor(
  workspace: typeof story | typeof epic | typeof generic,
  overrides: Partial<React.ComponentProps<typeof TerminalGridCaption>> = {},
) {
  return render(
    <TerminalGridCaption
      tab={tab as never}
      isActive={true}
      background="#000"
      foreground="#fff"
      onFocusCell={() => undefined}
      onZoomCell={() => undefined}
      onClose={() => undefined}
      workspace={workspace as never}
      teamKey="t1"
      {...overrides}
    />,
  );
}

beforeEach(() => {
  tiles.openFileInTiles.mockReset().mockReturnValue(false);
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sid-a": "codex" },
  });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  useHeldOutputStore.setState({ bySession: {} });
  useViewerStore.setState({
    sourceDiffShownBySession: {},
    worktreeEditorOpenBySession: {},
    sourceDiffSelectedFile: {},
    sourceDiffMode: {},
    sourceDiffBaseMode: {},
    sourceDiffSelectedSha: {},
    sourceDiffHistoryMode: {},
    sourceDiffViewOptions: {},
    progressBySession: {},
  });
  useTabSourceRepoMock.mockReturnValue({ folder: null, repo: null });
  vi.clearAllMocks();
  resetSessionPrompts();
  sessionPromptMock.mockResolvedValue(NO_PROMPT);
});

const SWITCH = "chat-cli-switch-tab-a";
const chatSeg = () => screen.getByTestId(`${SWITCH}-chat`);
const cliSeg = () => screen.getByTestId(`${SWITCH}-cli`);

describe("TerminalGridCaption Chat | CLI switch", () => {
  it.each(["gemini", "aider", "cursor-agent"])("has no switch for detected %s", (cli) => {
    useAgentStateStore.getState().setProcessAgent("sid-a", cli);
    mountFor(story);
    expect(screen.queryByTestId(SWITCH)).toBeNull();
    openAgentInboxRail("sid-a");
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]).toBeUndefined();
    cleanup();
  });

  it("has no switch on a shell, offers it for a live agent, and removes it at exit", () => {
    useAgentStateStore.getState().setProcessAgent("sid-a", null);
    mountFor(story);
    expect(screen.queryByTestId(SWITCH)).toBeNull();
    act(() => useAgentStateStore.getState().setProcessAgent("sid-a", "codex"));
    expect(screen.getByTestId(SWITCH)).toBeInTheDocument();
    act(() => useAgentStateStore.getState().setProcessAgent("sid-a", null));
    expect(screen.queryByTestId(SWITCH)).toBeNull();
    cleanup();
  });

  it.each(REGISTERED_AGENT_CLIS.map((row) => row.runtime))(
    "flips detected %s between its CLI and its chat on the tab's sessionId",
    (cli) => {
      useAgentStateStore.getState().setProcessAgent("sid-a", cli);
      mountFor(story);
      expect(useAgentInboxRailStore.getState().bySession["sid-a"]).toBeUndefined();
      expect(cliSeg()).toHaveAttribute("aria-checked", "true");
      fireEvent.click(chatSeg());
      expect(useAgentInboxRailStore.getState().bySession["sid-a"]).toBeDefined();
      // A click moves the keyboard into the chat: the composer is asked for.
      expect(useAgentInboxRailStore.getState().bySession["sid-a"]?.composeRequest).toBe(1);
      expect(chatSeg()).toHaveAttribute("aria-checked", "true");
      fireEvent.click(cliSeg());
      expect(useAgentInboxRailStore.getState().bySession["sid-a"]?.shown).toBe(false);
      expect(cliSeg()).toHaveAttribute("aria-checked", "true");
      cleanup();
    },
  );

  it("an arrow key flips the view without asking for the composer", () => {
    mountFor(story);
    cliSeg().focus();
    fireEvent.keyDown(cliSeg(), { key: "ArrowLeft" });
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]).toEqual({
      composeRequest: 0,
      shown: true,
    });
    expect(chatSeg()).toHaveFocus();
    fireEvent.keyDown(chatSeg(), { key: "ArrowRight" });
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]?.shown).toBe(false);
    expect(cliSeg()).toHaveFocus();
    cleanup();
  });

  it("follows the tab's own state, per tab, and survives a remount", () => {
    useAgentInboxRailStore.getState().open("sid-a");
    const { unmount } = mountFor(story);
    expect(chatSeg()).toHaveAttribute("aria-checked", "true");
    unmount();
    mountFor(story);
    expect(chatSeg()).toHaveAttribute("aria-checked", "true");
    cleanup();
  });

  describe("by the caption's measured width", () => {
    let ro: ReturnType<typeof stubResizeObserver>;
    afterEach(() => ro.restore());
    it.each([
      [479, false],
      [480, true],
    ])("at %i px the segments carry words: %s", (width, words) => {
      ro = stubResizeObserver(width);
      mountFor(story);
      expect(screen.queryByText("Chat") !== null).toBe(words);
      expect(chatSeg()).toHaveAccessibleName("Chat");
      cleanup();
    });
  });

  it("carries the session's unread count on the Chat segment, and says it in its name", async () => {
    agentReadSessionsMock.mockResolvedValueOnce([
      {
        handle: "sid-a",
        displayName: "A",
        state: "idle",
        launchedBy: null,
        unread: 2,
        oldestUnreadAt: null,
      },
    ]);
    mountFor(story, { teamKey: "acme:default" });
    await waitFor(() => expect(chatSeg()).toHaveAccessibleName("Chat, 2 unread"));
    expect(chatSeg()).toHaveTextContent("2");
    cleanup();
  });

  it("shows no count when nothing is unread", async () => {
    // The roster is one store for every inbox surface: drop the last test's read.
    useInboxSessionsStore.setState({ sessions: null });
    mountFor(story, { teamKey: "acme:default" });
    await waitFor(() => expect(agentReadSessionsMock).toHaveBeenCalled());
    await Promise.resolve();
    expect(chatSeg()).toHaveAccessibleName("Chat");
    cleanup();
  });

  it("says what the covered CLI holds, and when it needs you", () => {
    useAgentInboxRailStore.getState().open("sid-a");
    useHeldOutputStore.setState({ bySession: { "sid-a": 214 } });
    const ro2 = stubResizeObserver(700);
    mountFor(story);
    expect(cliSeg()).toHaveTextContent("214 new");
    act(() => useHeldOutputStore.setState({ bySession: {} }));
    expect(cliSeg()).not.toHaveTextContent("new");
    expect(cliSeg()).not.toHaveAttribute("data-needs");
    act(() => {
      projectSessionStatus("sid-a", "paused", { needsYouKind: "permission" });
    });
    expect(cliSeg()).toHaveAttribute("data-needs", "true");
    expect(cliSeg()).toHaveTextContent("Waiting on you");
    resetSessionProjection();
    ro2.restore();
    cleanup();
  });

  it("the close × after it is faintly visible at rest, so its space never reads as empty margin", () => {
    const { getByTestId } = mountFor(story);
    const close = getByTestId("terminal-grid-caption-close-tab-a");
    expect(close.className).not.toContain("opacity-0");
    expect(close.className).toContain("opacity-35");
    cleanup();
  });
});

describe("TerminalGridCaption: a CLI started by hand, with no launch mark", () => {
  it.each(AGENT_RUNTIMES)(
    "%s gets the switch, and once its chat shows, the held count and the needs-you flag",
    (cli) => {
      useAgentStateStore.setState({ processAgentBySession: { "sid-a": cli } });
      const ro2 = stubResizeObserver(700);
      mountFor(story);
      expect(useAgentInboxRailStore.getState().pending["sid-a"]).toBeUndefined();
      expect(screen.getByTestId(SWITCH)).toBeInTheDocument();
      fireEvent.click(chatSeg());
      act(() => useHeldOutputStore.setState({ bySession: { "sid-a": 12 } }));
      expect(cliSeg()).toHaveTextContent("12 new");
      act(() => {
        useHeldOutputStore.setState({ bySession: {} });
        projectSessionStatus("sid-a", "paused", { needsYouKind: "permission" });
      });
      expect(cliSeg()).toHaveAttribute("data-needs", "true");
      resetSessionProjection();
      ro2.restore();
      cleanup();
    },
  );
});

describe("TerminalGridCaption: the face, pill and pending ring of a CLI started by hand", () => {
  /** The roster's bare row for the tab: what runs there, with no saved agent. */
  const listed = (row: object) =>
    useAgentListProjectionStore.setState({
      sessions: [{ handle: "sid-a", sessionId: "sid-a", alive: true, ...row } as never],
    });
  const hooked = (state: "working" | "idle") =>
    useAgentStateStore.setState({
      bySession: { "sid-a": { t1: null, t2: null, state, agent: "claude" } },
      processAgentBySession: {},
    });
  afterEach(() => useAgentListProjectionStore.setState({ sessions: null }));

  it("has a lettered face and a dashed by-hand pill in place of the cwd", () => {
    listed({ kind: "live-pty", detected: { cli: "claude", dot: null } });
    hooked("working");
    mountFor(story);
    expect(screen.getByTestId("terminal-grid-caption-hand-tab-a")).toHaveTextContent("by hand");
    expect(screen.getByTestId("terminal-grid-caption-face-tab-a")).toHaveTextContent("C");
    expect(screen.getByTestId("terminal-grid-caption-focus-tab-a")).toHaveAccessibleName(
      /^Claude\b/,
    );
    expect(screen.queryByText("barb")).toBeNull();
  });

  it("a launched agent keeps its cwd, with no face or pill", () => {
    listed({ kind: "claude", agentRevision: "builtin/claude@13" });
    hooked("working");
    mountFor(story);
    expect(screen.queryByTestId("terminal-grid-caption-hand-tab-a")).toBeNull();
    expect(screen.queryByTestId("terminal-grid-caption-face-tab-a")).toBeNull();
    expect(screen.getByText("barb")).toBeInTheDocument();
  });

  it("the Chat segment has a dashed pending ring until the CLI is Ready, then the chat covers", () => {
    listed({ kind: "live-pty", detected: { cli: "claude", dot: null } });
    hooked("working");
    mountFor(story);
    expect(chatSeg()).toHaveAttribute("data-pending", "true");
    act(() => hooked("idle"));
    expect(chatSeg()).not.toHaveAttribute("data-pending");
    expect(chatSeg()).toHaveAttribute("aria-checked", "true");
  });

  it("clicking the selected CLI segment before Ready keeps the tab on the CLI past Ready", () => {
    listed({ kind: "live-pty", detected: { cli: "claude", dot: null } });
    hooked("working");
    mountFor(story);
    expect(chatSeg()).toHaveAttribute("data-pending", "true");
    fireEvent.click(cliSeg());
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]).toEqual({
      composeRequest: 0,
      shown: false,
    });
    expect(chatSeg()).not.toHaveAttribute("data-pending");
    act(() => hooked("idle"));
    expect(cliSeg()).toHaveAttribute("aria-checked", "true");
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]?.shown).toBe(false);
  });

  it("clicking the selected CLI segment before Ready hands the keyboard to the tab's terminal", async () => {
    listed({ kind: "live-pty", detected: { cli: "claude", dot: null } });
    hooked("working");
    render(
      <div data-focus-pane="tab-a" data-pane-active="">
        <TerminalGridCaption
          tab={tab as never}
          isActive={true}
          background="#000"
          foreground="#fff"
          onFocusCell={() => undefined}
          onZoomCell={() => undefined}
          onClose={() => undefined}
          workspace={story as never}
          teamKey="t1"
        />
        <InboxSplit tab={tab} teamKey="t1">
          <div className="xterm">
            <textarea data-testid="term" />
          </div>
        </InboxSplit>
      </div>,
    );
    act(() => cliSeg().focus());
    fireEvent.click(cliSeg());
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(screen.getByTestId("term")).toHaveFocus();
    cleanup();
  });

  it("a CLI only the process tree knows of has no ring: it stays on the CLI", () => {
    useAgentStateStore.setState({ processAgentBySession: { "sid-a": "claude" } });
    listed({ kind: "live-pty", detected: { cli: "claude", dot: null, processOnly: true } });
    mountFor(story);
    expect(chatSeg()).not.toHaveAttribute("data-pending");
  });
});

describe("TerminalGridCaption Diff / Editor toggles and Open story (SW-TP CAP-6)", () => {
  it("Diff click flips sourceDiffShownBySession for the tab's sessionId", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    const { getByTestId } = mountFor(story);
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBeFalsy();
    fireEvent.click(getByTestId("terminal-grid-caption-diff-tab-a"));
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(true);
    fireEvent.click(getByTestId("terminal-grid-caption-diff-tab-a"));
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(false);
    cleanup();
  });

  it("Editor click flips worktreeEditorOpenBySession and closes any open Diff on the same session", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    useViewerStore.setState({ sourceDiffShownBySession: { "sid-a": true } });
    const { getByTestId } = mountFor(story);
    fireEvent.click(getByTestId("terminal-grid-caption-editor-tab-a"));
    expect(useViewerStore.getState().worktreeEditorOpenBySession["sid-a"]).toBe(true);
    // Sibling-close (closeSiblingOverlays): Editor opens, Diff closes on same sid.
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(false);
    cleanup();
  });

  it.each([
    ["story", story, "Open story in viewer", "/r/t1/stories/S-1.md"],
    ["epic", epic, "Open epic in viewer", "/r/t1/stories/e/README.md"],
  ] as const)(
    "a shell tab in a %s workspace opens its doc in the viewer",
    (_kind, ws, label, doc) => {
      const openDoc = vi.fn();
      useViewerStore.setState({ openStoryDocForTeam: openDoc });
      useAgentStateStore.getState().setProcessAgent("sid-a", null);
      const { getByTestId } = mountFor(ws);
      const button = getByTestId("terminal-grid-caption-story-tab-a");
      expect(button).toHaveAttribute("aria-label", label);
      // It opens a document: no pressed state to report.
      expect(button).not.toHaveAttribute("aria-pressed");
      fireEvent.click(button);
      expect(openDoc).toHaveBeenCalledWith("t1", doc);
      cleanup();
    },
  );

  it("with tiles on, a shell tab's story control still opens its doc in the main view", () => {
    const openDoc = vi.fn();
    useViewerStore.setState({ openStoryDocForTeam: openDoc });
    useAgentStateStore.getState().setProcessAgent("sid-a", null);
    tiles.openFileInTiles.mockReturnValue(true);
    const { getByTestId } = mountFor(story);
    fireEvent.click(getByTestId("terminal-grid-caption-story-tab-a"));
    expect(tiles.openFileInTiles).not.toHaveBeenCalled();
    expect(openDoc).toHaveBeenCalledWith("t1", "/r/t1/stories/S-1.md");
    cleanup();
  });

  it("an agent tab has no story control in its caption: its story is pinned in its chat", () => {
    mountFor(story);
    expect(screen.queryByTestId("terminal-grid-caption-story-tab-a")).toBeNull();
    expect(screen.queryByTestId("terminal-grid-caption-hud-tab-a")).toBeNull();
    cleanup();
  });
});

describe("TerminalGridCaption capability-gated icon visibility (SW-TP CAP-6)", () => {
  it("story + git working tree renders Editor + Diff + Inbox, and no story control on an agent tab", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    mountFor(story);
    expect(screen.queryByTestId("terminal-grid-caption-story-tab-a")).toBeNull();
    expect(screen.getByTestId("terminal-grid-caption-editor-tab-a")).toBeTruthy();
    expect(screen.getByTestId("terminal-grid-caption-diff-tab-a")).toBeTruthy();
    expect(screen.getByTestId("chat-cli-switch-tab-a")).toBeTruthy();
    cleanup();
  });

  // SW-VE-12: Editor renders on every folder-rooted kind; the Diff icon
  // still gates on `diffCapable` so an `epic` / `git-sync` cwd (which lives
  // inside its own git parent — the context repo — and would show a
  // misleading enclosing-repo diff) keeps the icon off while gaining the
  // editor affordance.
  it("SW-VE-12: epic tile renders Editor + Inbox (Diff stays off — not diffCapable)", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/epic" },
      repo: null,
    });
    mountFor(epic);
    expect(screen.getByTestId("terminal-grid-caption-editor-tab-a")).toBeTruthy();
    expect(screen.queryByTestId("terminal-grid-caption-diff-tab-a")).toBeNull();
    expect(screen.getByTestId("chat-cli-switch-tab-a")).toBeTruthy();
    cleanup();
  });

  it("SW-VE-12: a `generic` cwd that is NOT a git working tree still renders Diff + Editor", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/gen" },
      repo: null,
    });
    mountFor(generic);
    expect(screen.getByTestId("terminal-grid-caption-diff-tab-a")).toBeTruthy();
    expect(screen.getByTestId("terminal-grid-caption-editor-tab-a")).toBeTruthy();
    expect(screen.getByTestId("chat-cli-switch-tab-a")).toBeTruthy();
    cleanup();
  });

  it("generic cwd that IS a git working tree keeps Diff + Editor (AC-1 full)", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/gen" },
      repo: { root: "/w/gen", isRoot: true },
    });
    mountFor(generic);
    expect(screen.getByTestId("terminal-grid-caption-diff-tab-a")).toBeTruthy();
    expect(screen.getByTestId("terminal-grid-caption-editor-tab-a")).toBeTruthy();
    cleanup();
  });
});

describe("TerminalGridCaption progress-note slot (SW-TP CAP-7)", () => {
  it("renders the latest signal_progress note between the identity and the icons", () => {
    useViewerStore.setState({
      progressBySession: {
        "sid-a": {
          phase: "dev",
          note: "writing src/foo.tsx",
          updatedAtMs: 1000,
          settled: false,
          step: null,
          total: null,
          stepsSeen: 0,
        } as never,
      },
    });
    mountFor(story);
    const slot = screen.getByTestId("terminal-grid-caption-progress-tab-a");
    expect(slot.textContent).toContain("writing src/foo.tsx");
    cleanup();
  });

  it("italicizes a settled note (muted appearance)", () => {
    useViewerStore.setState({
      progressBySession: {
        "sid-a": {
          phase: "done",
          note: "Finished",
          updatedAtMs: 1000,
          settled: true,
          step: null,
          total: null,
          stepsSeen: 0,
        } as never,
      },
    });
    mountFor(story);
    const slot = screen.getByTestId("terminal-grid-caption-progress-tab-a");
    expect(slot.className).toMatch(/italic/);
    cleanup();
  });

  it("omits the slot entirely when no progress note exists", () => {
    mountFor(story);
    expect(screen.queryByTestId("terminal-grid-caption-progress-tab-a")).toBeNull();
    cleanup();
  });
});

describe("TerminalGridCaption live cwd slot (SW-TP CAP-11 / CAP-13)", () => {
  it("shows the tab name as fallback when the resolver returns null", () => {
    mountFor(story);
    expect(screen.getByText("barb")).toBeTruthy();
    cleanup();
  });

  it("keeps the absolute path off the caption face but gives it to screen readers", async () => {
    const abs = "/Users/dev/.codesense/users/1234567/orgs/acme/team-context/default/content";
    sessionPromptMock.mockResolvedValue({ cwd: abs, home: "/Users/dev", git: null });
    const { getByTestId } = mountFor(story);
    const name = getByTestId("terminal-grid-caption-focus-tab-a");
    await vi.waitFor(() => expect(name.textContent).toContain("default/content"));
    expect(name.textContent).not.toContain("/Users/");
    // The full path stays available to screen readers (no hover card, #1973).
    expect(name.getAttribute("aria-description")).toBe(abs);
    cleanup();
  });

  it("takes its height from the shared --tile-caption-height token", () => {
    const { getByTestId } = mountFor(story);
    expect(getByTestId("terminal-grid-caption-tab-a").className).toContain(
      "h-[var(--tile-caption-height)]",
    );
    cleanup();
  });

  it("invokes the prompt resolver with the tab's sessionId on mount", () => {
    mountFor(story);
    expect(sessionPromptMock).toHaveBeenCalledWith("sid-a");
    cleanup();
  });
});

describe("TerminalGridCaption prompt segment", () => {
  const GIT = {
    branch: "feat/prompt",
    detached: false,
    sha: "0123456789abcdef0123456789abcdef01234567",
    upstream: "origin/feat/prompt",
    staged: 1,
    modified: 2,
    untracked: 0,
    conflicted: 0,
    ahead: 3,
    behind: 0,
  };

  it("reads the cwd like a prompt: ~, the last two segments, the leaf emphasized", async () => {
    sessionPromptMock.mockResolvedValue({
      cwd: "/Users/dev/.codesense/users/1234567/_worker/acme/team-context/default/demo-child",
      home: "/Users/dev",
      git: null,
    });
    mountFor(story);
    const label = await screen.findByTestId("prompt-path");
    expect(label.getAttribute("aria-label")).toBe("~/…/default/demo-child");
    expect(screen.getByTestId("prompt-path-leaf").textContent).toBe("demo-child");
    expect(screen.queryByText("barb")).toBeNull();
    expect(screen.queryByTestId("terminal-grid-caption-git-tab-a")).toBeNull();
    cleanup();
  });

  it("shows the git segment inside a checkout and opens the diff from it", async () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    sessionPromptMock.mockResolvedValue({ cwd: "/w/story", home: "/Users/me", git: GIT });
    mountFor(story);
    const segment = await screen.findByTestId("terminal-grid-caption-git-tab-a");
    expect(screen.getByTestId("prompt-git-ref").textContent).toBe("feat/prompt");
    expect(screen.getByTestId("prompt-git-+").textContent).toBe("+1");
    expect(screen.getByTestId("prompt-git-~").textContent).toBe("~2");
    expect(screen.getByTestId("prompt-git-⇡").textContent).toBe("⇡3");
    expect(segment.tagName).toBe("BUTTON");
    fireEvent.click(segment);
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(true);
    // The same element stays mounted (the diff returns focus to it on Esc),
    // now aria-disabled.
    expect(screen.getByTestId("terminal-grid-caption-git-tab-a")).toBe(segment);
    expect(segment.getAttribute("aria-disabled")).toBe("true");
    // Only ever opens: a second click leaves it open.
    fireEvent.click(segment);
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(true);
    cleanup();
  });

  it("the caption menu's Open diff leaves focus with the overlay and never reaches the caption", async () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    sessionPromptMock.mockResolvedValue({ cwd: "/w/story", home: "/Users/me", git: GIT });
    const onFocusCell = vi.fn();
    const onZoomCell = vi.fn();
    mountFor(story, { onFocusCell, onZoomCell });
    await screen.findByTestId("terminal-grid-caption-git-tab-a");
    // Stands in for the diff overlay, which focuses itself (in an effect) on opening.
    const overlay = document.createElement("div");
    overlay.tabIndex = -1;
    document.body.appendChild(overlay);
    const unsub = useViewerStore.subscribe((st) => {
      if (st.sourceDiffShownBySession["sid-a"]) queueMicrotask(() => overlay.focus());
    });
    const name = screen.getByText("story");
    name.closest("button")!.focus();
    fireEvent.contextMenu(name);
    const item = await screen.findByRole("menuitem", { name: "Open diff" });
    fireEvent.click(item);
    fireEvent.doubleClick(item);
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(true);
    // Radix restores focus on a timer after the menu unmounts.
    await new Promise((r) => setTimeout(r, 20));
    expect(document.activeElement).toBe(overlay);
    expect(onFocusCell).not.toHaveBeenCalled();
    expect(onZoomCell).not.toHaveBeenCalled();
    unsub();
    overlay.remove();
    cleanup();
  });

  it("the menu's Open diff records what had focus before the menu as the diff's return target", async () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    sessionPromptMock.mockResolvedValue({ cwd: "/w/story", home: "/Users/me", git: GIT });
    mountFor(story);
    await screen.findByTestId("terminal-grid-caption-git-tab-a");
    const terminal = document.createElement("textarea");
    document.body.appendChild(terminal);
    terminal.focus();
    fireEvent.contextMenu(screen.getByText("story"));
    const item = await screen.findByRole("menuitem", { name: "Open diff" });
    expect(document.activeElement).not.toBe(terminal);
    fireEvent.click(item);
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(true);
    expect(takeSourceDiffReturnFocus("sid-a")).toBe(terminal);
    terminal.remove();
    cleanup();
  });

  it("the menu's Open diff hands focus back to what had it when the overlay takes none", async () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    sessionPromptMock.mockResolvedValue({ cwd: "/w/story", home: "/Users/me", git: GIT });
    mountFor(story);
    await screen.findByTestId("terminal-grid-caption-git-tab-a");
    const terminal = document.createElement("textarea");
    document.body.appendChild(terminal);
    terminal.focus();
    fireEvent.contextMenu(screen.getByText("story"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open diff" }));
    expect(useViewerStore.getState().sourceDiffShownBySession["sid-a"]).toBe(true);
    // Nothing took focus on opening: it must not be left on the unmounted menu item.
    await waitFor(() => expect(document.activeElement).toBe(terminal));
    terminal.remove();
    cleanup();
  });

  it("SW-VE-12: the git segment opens the diff on every folder-rooted kind", async () => {
    // Every tab now carries the diff affordance — a non-git cwd just lands
    // in the overlay's "No repository for this workspace yet." empty state. So the segment is a
    // live button, not a read-only span, on a `generic` tab too.
    sessionPromptMock.mockResolvedValue({ cwd: "/w/gen", home: null, git: GIT });
    mountFor(generic);
    const segment = await screen.findByTestId("terminal-grid-caption-git-tab-a");
    expect(segment.tagName).toBe("BUTTON");
    cleanup();
  });

  it("puts the Machine's label before a remote tab's path, abbreviating its home", async () => {
    sessionPromptMock.mockResolvedValue({
      cwd: "/home/ubuntu/work/codesense",
      home: "/home/ubuntu",
      git: null,
    });
    render(
      <TerminalGridCaption
        tab={{ ...tab, origin: { machineId: "codesense-test-1", member: "m" } } as never}
        isActive={true}
        background="#000"
        foreground="#fff"
        onFocusCell={() => undefined}
        onZoomCell={() => undefined}
        onClose={() => undefined}
        workspace={story as never}
        teamKey="t1"
      />,
    );
    const label = await screen.findByTestId("prompt-path");
    expect(label.getAttribute("aria-label")).toBe("~/work/codesense");
    expect(screen.getByTestId("prompt-machine").textContent).toBe("codesense-test-1");
    cleanup();
  });
});

// ---------------------------------------------------------------------------
// SW-IB1-D1: focus-line underline rule, capability gating, tooltips, no scale
// ---------------------------------------------------------------------------

describe("TerminalGridCaption focus-line rule (SW-IB1-D1)", () => {
  // The underline rule: exactly ONE caption on screen may carry the 2px
  // --focus underline — the active tab in the focused tile. Every other
  // caption shows the 1px --border baseline. The 2px replaces the 1px (no
  // stacking). Driven by `tileFocusIndicator` which the mount site threads
  // only for that caption.
  it("renders a 2px solid border on the active+focused caption", () => {
    const { getByTestId } = mountFor(story, { tileFocusIndicator: "on" });
    const caption = getByTestId("terminal-grid-caption-tab-a");
    // Tailwind `border-b-2` stamps the 2px width; the color is supplied by
    // the `.cs-focus-line[data-focus-indicator="on"]` CSS rule in
    // styles/focus-indicator.css. We assert on both signals.
    expect(caption.className).toContain("border-b-2");
    expect(caption.className).not.toContain("border-b "); // no 1px baseline stacking
    expect(caption.className).toMatch(/\bcs-focus-line\b/);
    expect(caption.dataset.focusIndicator).toBe("on");
    expect(caption.dataset.focusLine).toBe("on");
    cleanup();
  });

  it("renders a 1px baseline on captions without the focus indicator", () => {
    const { getByTestId } = mountFor(story, { tileFocusIndicator: undefined });
    const caption = getByTestId("terminal-grid-caption-tab-a");
    // 1px (`border-b`) and the focus-line class without an indicator attr —
    // which the CSS paints as the neutral border tone (NOT focus-blue).
    expect(caption.className).toMatch(/\bborder-b\b/);
    expect(caption.className).not.toContain("border-b-2");
    expect(caption.className).toMatch(/\bcs-focus-line\b/);
    expect(caption.dataset.focusIndicator).toBeUndefined();
    expect(caption.dataset.focusLine).toBeUndefined();
    cleanup();
  });

  it("exactly one caption shows the 2px underline across a split grid state", () => {
    // Render four captions as a parent grid would: ONE tile focused with its
    // active tab (tab-a → tileFocusIndicator="on"), its sibling tabs and
    // every tab of unfocused tiles get no indicator.
    const { container, unmount } = render(
      <div>
        <TerminalGridCaption
          tab={{ ...tab, id: "t1", sessionId: "sid-1", name: "a" } as never}
          isActive={true}
          background="#000"
          foreground="#fff"
          onFocusCell={() => undefined}
          onZoomCell={() => undefined}
          onClose={() => undefined}
          workspace={story as never}
          teamKey="t1"
          tileFocusIndicator="on"
        />
        <TerminalGridCaption
          tab={{ ...tab, id: "t2", sessionId: "sid-2", name: "b" } as never}
          isActive={false}
          background="#000"
          foreground="#fff"
          onFocusCell={() => undefined}
          onZoomCell={() => undefined}
          onClose={() => undefined}
          workspace={story as never}
          teamKey="t1"
        />
        <TerminalGridCaption
          tab={{ ...tab, id: "t3", sessionId: "sid-3", name: "c" } as never}
          isActive={true}
          background="#000"
          foreground="#fff"
          onFocusCell={() => undefined}
          onZoomCell={() => undefined}
          onClose={() => undefined}
          workspace={story as never}
          teamKey="t1"
        />
        <TerminalGridCaption
          tab={{ ...tab, id: "t4", sessionId: "sid-4", name: "d" } as never}
          isActive={false}
          background="#000"
          foreground="#fff"
          onFocusCell={() => undefined}
          onZoomCell={() => undefined}
          onClose={() => undefined}
          workspace={story as never}
          teamKey="t1"
        />
      </div>,
    );
    // Caption root testids are exactly `terminal-grid-caption-t{1..4}`; the
    // regex filter rules out focus-button / icon-button children (which share
    // the prefix but add their own suffix after another dash).
    const captions = Array.from(
      container.querySelectorAll<HTMLElement>('[data-testid^="terminal-grid-caption-t"]'),
    ).filter((el) => /^terminal-grid-caption-t[1-4]$/.test(el.dataset.testid ?? ""));
    expect(captions).toHaveLength(4);
    const underlined = captions.filter((el) => el.className.includes("border-b-2"));
    expect(underlined).toHaveLength(1);
    expect(underlined[0].dataset.testid).toBe("terminal-grid-caption-t1");
    // The three others get the 1px baseline — no stacking anywhere.
    for (const el of captions.filter((c) => c !== underlined[0])) {
      expect(el.className).toMatch(/\bborder-b\b/);
      expect(el.className).not.toContain("border-b-2");
      // No `data-focus-indicator` → `.cs-focus-line` paints the neutral tone.
      expect(el.dataset.focusIndicator).toBeUndefined();
    }
    unmount();
  });

  it("dim focus indicator still widens the border to 2px (focus moved to app chrome, not away)", () => {
    const { getByTestId } = mountFor(story, { tileFocusIndicator: "dim" });
    const caption = getByTestId("terminal-grid-caption-tab-a");
    expect(caption.className).toContain("border-b-2");
    cleanup();
  });
});

describe("TerminalGridCaption capability gating (SW-IB1-D1 + SW-VE-12)", () => {
  // Post SW-VE-12: Editor + Diff icons are no longer probe-gated — they mount
  // on every folder-rooted kind. Open story in viewer gates on `caps.storyInViewer`
  // (kind-level; story + epic only).

  it("Open story in viewer does NOT render when caps.storyInViewer is false", () => {
    // A workspace kind without storyInViewer is `generic`.
    useTabSourceRepoMock.mockReturnValue({ folder: null, repo: null });
    useAgentStateStore.getState().setProcessAgent("sid-a", null);
    mountFor(generic);
    expect(screen.queryByTestId("terminal-grid-caption-story-tab-a")).toBeNull();
    cleanup();
  });

  it("SW-VE-12: Editor + Diff icons render on a `story` tile independent of probe state", () => {
    // Story is both `sourceCapable` + `diffCapable`, so the two icons mount
    // on the kind alone — probe state no longer gates them.
    useTabSourceRepoMock.mockReturnValue({ folder: null, repo: null });
    mountFor(story);
    expect(screen.getByTestId("terminal-grid-caption-editor-tab-a")).toBeTruthy();
    expect(screen.getByTestId("terminal-grid-caption-diff-tab-a")).toBeTruthy();
    expect(screen.getByTestId("chat-cli-switch-tab-a")).toBeTruthy();
    cleanup();
  });

  it("SW-VE-12: the Editor button carries its canonical aria-label on every kind", () => {
    useTabSourceRepoMock.mockReturnValue({ folder: null, repo: null });
    const { container } = mountFor(story);
    const editor = container.querySelector('[aria-label="Code editor"]');
    expect(editor).not.toBeNull();
    cleanup();
  });
});

describe("TerminalGridCaption two-register tooltips + canonical labels (SW-IB1-D1)", () => {
  it("every rendered icon carries its canonical aria-label from the DESIGN tooltip table", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    mountFor(story);
    // Canonical labels per EXPERIENCE § Voice and Tone § Tooltips.
    expect(screen.getByTestId("terminal-grid-caption-editor-tab-a")).toHaveAttribute(
      "aria-label",
      "Code editor",
    );
    expect(screen.getByTestId("terminal-grid-caption-diff-tab-a")).toHaveAttribute(
      "aria-label",
      "Diff",
    );
    expect(screen.getByTestId("chat-cli-switch-tab-a-chat")).toHaveAttribute("aria-label", "Chat");
    expect(screen.getByTestId("chat-cli-switch-tab-a-cli")).toHaveAttribute("aria-label", "CLI");
    cleanup();
  });

  it("a shell tab's Open story in viewer names the shortcut in its tooltip", async () => {
    useAgentStateStore.getState().setProcessAgent("sid-a", null);
    mountFor(story);
    fireEvent.focus(screen.getByTestId("terminal-grid-caption-story-tab-a"));
    expect((await screen.findAllByText(/Open story in viewer/)).length).toBeGreaterThan(0);
    const key = formatKeystrokeDisplay("CmdOrCtrl+Shift+U");
    expect(screen.getAllByText(key).length).toBeGreaterThan(0);
    cleanup();
  });

  it("every toggle carries aria-pressed reflecting its open/closed state", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    const { getByTestId } = mountFor(story);
    for (const kind of ["editor", "diff"]) {
      const btn = getByTestId(`terminal-grid-caption-${kind}-tab-a`);
      expect(btn.getAttribute("aria-pressed")).toBe("false");
    }
    fireEvent.click(getByTestId("terminal-grid-caption-diff-tab-a"));
    expect(getByTestId("terminal-grid-caption-diff-tab-a").getAttribute("aria-pressed")).toBe(
      "true",
    );
    cleanup();
  });
});

describe("TerminalGridCaption press-is-color-not-motion (SW-IB1-D1)", () => {
  // Pressed = overlay-open: the icon paints a color-mix accent fill at 85%
  // over the toolbar bg, with --accent-foreground text (readable on the fill) —
  // NO scale transform anywhere.
  it("the pressed Diff button paints an accent-fill background and sets no transform", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    const { getByTestId } = mountFor(story);
    fireEvent.click(getByTestId("terminal-grid-caption-diff-tab-a"));
    const btn = getByTestId("terminal-grid-caption-diff-tab-a");
    // The pressed background is a Tailwind arbitrary utility (DESIGN §
    // toolbar-icon-pressed-bg: color-mix 85% accent). We stamp the exact
    // mix on the className so it stays assertable in jsdom.
    const className = btn.className;
    expect(className).toContain("color-mix");
    expect(className).toContain("--accent");
    expect(className).toContain("--accent-foreground");
    // No `transform: scale(...)` anywhere on the button — press is color.
    expect(btn.style.transform || "").not.toContain("scale");
    expect(btn.className).not.toContain("scale-");
    expect(getComputedStyle(btn).transform || "").not.toContain("scale");
    cleanup();
  });

  it("no scale transform appears in any caption class or style when toggled", () => {
    useTabSourceRepoMock.mockReturnValue({
      folder: { kind: "folder", cwd: "/w/story" },
      repo: { root: "/w/story", isRoot: true },
    });
    const { container, getByTestId } = mountFor(story);
    fireEvent.click(getByTestId("terminal-grid-caption-diff-tab-a"));
    // Scan every descendant for scale( — the file must stay motion-free on press.
    for (const el of container.querySelectorAll<HTMLElement>("*")) {
      expect(el.className?.toString?.() ?? "").not.toContain("scale-");
      expect(el.style.transform || "").not.toContain("scale");
    }
    cleanup();
  });
});
