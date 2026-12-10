// SPDX-License-Identifier: MIT
/**
 * An agent's tab in a tile's bar: its face from its own team with its status mark, a chip for an
 * agent of another team (the name shrinks first), its model, folder and what it is doing now in
 * the tooltip, a needs marker (no dot, no line) while it waits on the person and an accent dot
 * while it has arrived in the background. Nothing on it switches team. A `Profiler` around the
 * bar, and one around the tile's activity row and its switch with the Party badge, shows that
 * another agent's faces, status, progress, mail, needs-you item or room commit nothing here.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const packs = vi.hoisted(() => ({ list: vi.fn() }));
/** The person's unread posts by room, as `workspace_chat_human_rooms` reads them. */
const rooms = vi.hoisted(() => ({ unread: {} as Record<string, number> }));
const events = vi.hoisted(() => new Map<string, () => void>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: () => void) => {
    events.set(name, handler);
    return Promise.resolve(() => {});
  },
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  sessionsRunningProcesses: vi.fn(() => new Promise(() => {})),
  avatarPacksListForTeam: (teamKey: string) => packs.list(teamKey),
  workspaceChatHumanRooms: vi.fn(async () =>
    Object.entries(rooms.unread).map(([workspaceId, unread]) => ({ workspaceId, unread })),
  ),
  sessionRecord: vi.fn(async ({ handle }: { handle: string }) =>
    handle.endsWith("/dev") ? { model: "claude-opus-5-5", sessionIds: ["sa"] } : null,
  ),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));
/** The options each session's prompt was asked for with. */
const promptOptions = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/features/viewer/hooks/use-session-prompt", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/hooks/use-session-prompt")>()),
  useSessionPrompt: (sessionId: string | undefined, _ref?: unknown, options?: unknown) => {
    if (sessionId) promptOptions.set(sessionId, options);
    return sessionId === "sa" ? { cwd: "/home/dev/core", home: "/home/dev", git: null } : null;
  },
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { liveHub, type HubSnapshot } from "@/features/dashboard/lib/live-hub";
import { resetNeedsYouSetForTests } from "@/features/weft/hooks/use-needs-you-set";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useAvatarPacksStore } from "@/shared/hooks/use-avatar-packs";
import { useOrgStore } from "@/shared/stores/org-store";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { AGENT_BAR_OVERFLOW_BELOW_PX, tabBarFit } from "@/shared/tiling/size-class";
import { TabBarFitContext } from "@/shared/tiling/use-tile-size-class";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";
import type { AgentSessionRow, SessionListRow } from "@/tauri/commands";

import { resetRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";

import { resetTileTabLiveForTests } from "../lib/tile-tab-live";
import { AgentActivityRow } from "./agent-activity-row";
import { TileTabBar, type TileTab } from "./tile-tab-bar";
import { tabFaceOfKey } from "./tile-tab-faces";

installTerminalLayoutHarness();

/** The host's needs-you set, as its topic publishes it. */
const needsYou: { push: ((rows: Record<string, unknown>[]) => void) | null } = { push: null };

const TEAM_A = "acme:alpha";
const TEAM_B = "acme:beta";
const DEV = "agent:acme:alpha/dev";
const QA = "agent:acme:alpha/qa";
const REVIEWER = "agent:acme:beta/reviewer";
const DOC = "doc:acme:alpha/notes.md";

const faceSetOf = (teamKey: string) => {
  const id = teamKey.split(":")[1];
  return {
    id,
    name: id,
    scope: "team" as const,
    faces: [{ id: "face", ref: `${id}:face`, label: id, src: `data:image/png;base64,${id}` }],
  };
};

const handleOf = (key: string) => {
  const [, org, rest] = /^agent:([^:]+):(.+)$/.exec(key)!;
  return `_worker/${org}/${rest}`;
};

const row = (key: string, sessionId: string, over: Partial<AgentSessionRow> = {}) =>
  ({
    handle: handleOf(key),
    sessionId,
    kind: "dashboard-launched",
    alive: true,
    backgrounded: false,
    startedWith: null,
    startedAtMs: 1,
    launcher: null,
    lastOutputMs: null,
    displayName: key.slice(key.lastIndexOf("/") + 1),
    avatar: `${key.split(":")[2].split("/")[0]}:face`,
    effectiveStatus: "thinking",
    ...over,
  }) as AgentSessionRow;

const OPS = "agent:acme:alpha/ops";
const SESSIONS: Record<string, string> = { [DEV]: "sa", [QA]: "sq", [REVIEWER]: "sb", [OPS]: "so" };

function place(teamKey: string, workspaceId: string, sessionIds: string[]) {
  useViewerStore.setState((st) => ({
    workspaces: {
      ...st.workspaces,
      [teamKey]: [
        ...(st.workspaces[teamKey] ?? []),
        { id: workspaceId, kind: "story", cwd: `/${workspaceId}`, status: "ready" },
      ],
    },
  }));
  seedTerminalTabs(teamKey, workspaceId, sessionIds, { active: sessionIds[0] });
}

const describeTab = (key: string): TileTab =>
  tabFaceOfKey(key, { onScreen: { org: "acme", team: "alpha" }, badge: null });

let commits = 0;
let barWidth: number | null = null;
const barOf = (keys: string[], activeKey = keys[0]) => {
  const bar = (
    <TileTabBar
      tabs={keys.map(describeTab)}
      activeKey={activeKey}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />
  );
  return (
    <Profiler id="bar" onRender={() => void commits++}>
      <TooltipProvider>
        {barWidth === null ? (
          bar
        ) : (
          <TabBarFitContext.Provider value={tabBarFit(barWidth)}>{bar}</TabBarFitContext.Provider>
        )}
      </TooltipProvider>
    </Profiler>
  );
};

const tabEl = (key: string) =>
  document.querySelector<HTMLElement>(`[data-tile-tab="${CSS.escape(key)}"]`)!;
const faceOf = (key: string) => tabEl(key).querySelector(".ag-face")?.getAttribute("data-face");

/** Render the bar, wait for every drawn tab's face, and count commits from zero. */
async function settle(keys: string[], activeKey = keys[0]) {
  const view = render(barOf(keys, activeKey));
  await waitFor(() => {
    // A tab folded into +N has no face drawn to wait for.
    for (const key of keys)
      if (key.startsWith("agent:") && tabEl(key)) expect(faceOf(key)).toBeTruthy();
  });
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  commits = 0;
  return view;
}

beforeEach(() => {
  commits = 0;
  barWidth = null;
  resetTileTabLiveForTests();
  resetNeedsYouSetForTests();
  needsYou.push = null;
  vi.spyOn(liveHub, "watch").mockImplementation((topic, _view, callback) => {
    if (topic === "needsYou") needsYou.push = (rows) => callback({ snapshot: rows } as HubSnapshot);
    return () => {};
  });
  packs.list.mockReset();
  packs.list.mockImplementation((teamKey: string) =>
    Promise.resolve({ packs: [faceSetOf(teamKey)], warnings: [] }),
  );
  useAvatarPacksStore.setState({ byTeam: {} });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "alpha" });
  useViewerStore.setState({ workspaces: {}, agentIdentity: {}, progressBySession: {} });
  useManagedSessionStore.setState({ pendingAsks: {} });
  useInboxSessionsStore.setState({
    sessions: Object.entries(SESSIONS).map(
      ([key, sessionId]) =>
        ({ handle: handleOf(key), sessionId, state: "running" }) as SessionListRow,
    ),
  });
  useAgentListProjectionStore.setState({
    sessions: Object.entries(SESSIONS).map(([key, sessionId]) => row(key, sessionId)),
    error: null,
  });
  place(TEAM_A, "wa", ["sa", "sq", "so"]);
  place(TEAM_B, "wb", ["sb"]);
});

describe("an agent's tab", () => {
  it("wears its face from its own team, ringed by its status in place of a corner dot", async () => {
    await settle([DEV, REVIEWER]);
    expect(faceOf(DEV)).toBe("alpha:face");
    expect(faceOf(REVIEWER)).toBe("beta:face");
    const ring = tabEl(DEV).querySelector<HTMLElement>("[data-agent-tab-mark]");
    expect(ring?.classList.contains("ag-tab-face-ring")).toBe(true);
    expect(ring?.dataset.ring).toMatch(/^(working|needs|ready|failed|stopped)$/);
    expect(ring?.getAttribute("role")).toBe("img");
    expect(tabEl(DEV).querySelector(".ag-tab-face-status")).toBeNull();
  });

  it("shows another team's chip after its name, and none for its own team", async () => {
    await settle([DEV, REVIEWER]);
    expect(tabEl(DEV).querySelector("[data-tile-tab-chip]")).toBeNull();
    const chip = tabEl(REVIEWER).querySelector<HTMLElement>("[data-tile-tab-chip]")!;
    expect(chip.textContent).toBe("beta");
    // The chip never shrinks; the name truncates first.
    expect(chip.className).toContain("flex-shrink-0");
    const name = tabEl(REVIEWER).querySelector<HTMLElement>("[data-tile-tab-name]")!;
    expect(name.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts its model, its folder and what it is doing now in its tooltip", async () => {
    useViewerStore.setState({
      progressBySession: { sa: { phase: "working", note: "Running the tests", atMs: 1 } },
    } as never);
    await settle([DEV]);
    await waitFor(() =>
      expect(screen.getByRole("tab").getAttribute("title")).toBe(
        "alpha/dev · acme · Opus 5.5 · ~/core · Running the tests",
      ),
    );
    expect(
      screen.getByRole("tab", { name: "alpha/dev · acme · Opus 5.5 · ~/core · Running the tests" }),
    );
    // Only the folder is shown, and a git move never changes it: the face reads nothing on one.
    expect(promptOptions.get("sa")).toEqual({ followGitMoves: false });
  });

  it("marks a tab that waits on the person, adding no dot or underline", async () => {
    await settle([DEV, QA]);
    expect(tabEl(QA).querySelector("[data-tile-tab-needs]")).toBeNull();
    const dots = () => tabEl(QA).querySelectorAll(".rounded-full").length;
    const before = dots();
    act(() => needsYou.push!([{ id: "agent:sq:permission", kind: "permission", session: "sq" }]));
    expect(tabEl(QA).querySelector("[data-tile-tab-needs]")).not.toBeNull();
    // The marker sits on an element already drawn; waiting adds no dot of its own.
    expect(dots()).toBe(before);
    expect(tabEl(DEV).querySelector("[data-tile-tab-needs]")).toBeNull();
    act(() => needsYou.push!([]));
    expect(tabEl(QA).querySelector("[data-tile-tab-needs]")).toBeNull();
  });

  it("wears an accent dot after it arrives behind the shown tab, until it is shown", async () => {
    const view = await settle([DOC]);
    view.rerender(barOf([DOC, QA], DOC));
    await waitFor(() => expect(faceOf(QA)).toBeTruthy());
    expect(tabEl(QA).querySelector("[data-tile-tab-arrived]")).not.toBeNull();
    view.rerender(barOf([DOC, QA], QA));
    expect(tabEl(QA).querySelector("[data-tile-tab-arrived]")).toBeNull();
  });

  it("an agent of another team opens with its chip and no team change, and nothing switches team", async () => {
    const setActiveTeam = vi.spyOn(useOrgStore.getState(), "setActiveTeam");
    const setActiveTeamIn = vi.spyOn(useOrgStore.getState(), "setActiveTeamIn");
    await settle([DEV, REVIEWER]);
    fireEvent.click(within(tabEl(REVIEWER)).getByRole("tab"));
    fireEvent.click(tabEl(REVIEWER).querySelector("[data-tile-tab-chip]")!);
    expect(setActiveTeam).not.toHaveBeenCalled();
    expect(setActiveTeamIn).not.toHaveBeenCalled();
    expect(useOrgStore.getState().activeTeamName).toBe("alpha");
    expect(screen.queryByRole("button", { name: /team/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: /team/i })).toBeNull();
  });
});

describe("an agent's tab redraws for its own agent only", () => {
  // Another agent of the same team that changes its own face may renumber the faces it shares
  // (their tags); its status, progress and mail, and another team's looks, are never read here.
  it("commits nothing for another agent's status, progress or mail, or another team's looks", async () => {
    await settle([DEV, QA]);
    act(() =>
      useAgentListProjectionStore.setState((s) => ({
        sessions: s.sessions!.map((r) =>
          r.sessionId === "so" ? { ...r, effectiveStatus: "awaiting-answer" } : r,
        ),
      })),
    );
    act(() =>
      useViewerStore.setState({
        progressBySession: { so: { phase: "working", note: "Deploying", atMs: 2 } },
      } as never),
    );
    act(() =>
      useInboxSessionsStore.setState((s) => ({
        sessions: s.sessions!.map((r) =>
          r.sessionId === "so" ? ({ ...r, unread: 3, groupUnread: 2 } as SessionListRow) : r,
        ),
      })),
    );
    act(() =>
      useViewerStore.setState({
        agentIdentity: { [TEAM_B]: { [handleOf(REVIEWER)]: { face: "beta:face" } } },
      }),
    );
    expect(commits).toBe(0);
  });
});

describe("an agent tile's activity row and switch redraw for their own agent only", () => {
  it("commit nothing for another agent's status, progress, mail, needs-you item or room", async () => {
    resetRoomUnreadForYou();
    rooms.unread = { "room-a": 2, "room-o": 1 };
    useAgentStateStore.setState({
      bySession: {},
      activityBySession: {},
      exitBySession: {},
      processAgentBySession: { sa: "claude", so: "claude" },
    });
    useInboxSessionsStore.setState((s) => ({
      sessions: s.sessions!.map((r) =>
        r.sessionId === "sa" || r.sessionId === "so"
          ? { ...r, chatWorkspaceId: r.sessionId === "sa" ? "room-a" : "room-o" }
          : r,
      ),
    }));
    let tile = 0;
    render(
      <Profiler id="tile" onRender={() => void tile++}>
        <TooltipProvider>
          <AgentActivityRow tileKey={DEV} sessionId="sa" live={false} />
        </TooltipProvider>
      </Profiler>,
    );
    // The row is up, and the bar carries no Party count: the room's count is on the workspace header.
    await screen.findByTestId("agent-activity-row");
    expect(document.querySelector("[data-party-count]")).toBeNull();
    expect(screen.getByTestId("agent-activity-row")).toBeTruthy();
    await act(async () => new Promise((r) => setTimeout(r, 10)));
    tile = 0;

    act(() =>
      useAgentListProjectionStore.setState((s) => ({
        sessions: s.sessions!.map((r) =>
          r.sessionId === "so" ? { ...r, effectiveStatus: "awaiting-answer" } : r,
        ),
      })),
    );
    act(() =>
      useViewerStore.setState({
        progressBySession: { so: { phase: "working", note: "Deploying", atMs: 2 } },
      } as never),
    );
    act(() =>
      useInboxSessionsStore.setState((s) => ({
        sessions: s.sessions!.map((r) =>
          r.sessionId === "so" ? ({ ...r, unread: 3, groupUnread: 2 } as SessionListRow) : r,
        ),
      })),
    );
    act(() => needsYou.push!([{ id: "n1", kind: "permission", session: "so" }]));
    rooms.unread = { "room-a": 2, "room-o": 6 };
    await act(async () => {
      events.get("codesense:workspace-chat-updated")?.();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(tile).toBe(0);

    // Its own agent's item does redraw it.
    act(() => needsYou.push!([{ id: "n2", kind: "permission", session: "sa" }]));
    expect(tile).toBeGreaterThan(0);
    expect(screen.getByTestId("agent-activity-row").dataset.state).toBe("input-needed");
  });
});

describe("an agent tab in a narrow tile", () => {
  const nameOf = (key: string) => tabEl(key).querySelector<HTMLElement>("[data-tile-tab-name]")!;

  it("under 560 px of the tile's width, an agent tab not shown wears its face and mark only", async () => {
    barWidth = AGENT_BAR_OVERFLOW_BELOW_PX - 1;
    await settle([DEV, QA, DOC], DEV);
    // The shown tab keeps its name; the others keep it for the tooltip and screen readers only.
    expect(nameOf(DEV).className).not.toContain("sr-only");
    expect(nameOf(QA).className).toContain("sr-only");
    expect(tabEl(QA).querySelector("[data-agent-tab-mark]")).not.toBeNull();
    expect(screen.getByRole("tab", { name: /^alpha\/qa/ })).toBeTruthy();
    // A file's tab has no face to stand for it, so it keeps its name.
    expect(nameOf(DOC).className).not.toContain("sr-only");
  });

  it("at 560 px every tab keeps its name", async () => {
    barWidth = AGENT_BAR_OVERFLOW_BELOW_PX;
    await settle([DEV, QA], DEV);
    expect(nameOf(QA).className).not.toContain("sr-only");
  });

  it("+N wears the most urgent mark of the tabs folded into it", async () => {
    barWidth = 250;
    // The fold is measured: each tab 100 px, "+N" 40, and a lane of 180 px holds only the shown one.
    const rect = (width: number) => ({
      width,
      height: 24,
      top: 0,
      left: 0,
      right: width,
      bottom: 24,
    });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.hasAttribute("data-tile-tab")) return rect(100) as DOMRect;
      if (this.hasAttribute("data-tile-tab-more")) return rect(40) as DOMRect;
      return rect(0) as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.querySelector(":scope > [role='tablist']") ? 180 : 0;
    });
    useManagedSessionStore.setState({
      pendingAsks: { q1: { sessionId: "so", question: "Ship it?" } },
    } as never);
    await settle([DEV, QA, OPS], DEV);
    const more = document.querySelector<HTMLElement>("[data-tile-tab-more]")!;
    expect(more.textContent).toContain("+2");
    expect(more.querySelector("[data-mark]")?.getAttribute("data-mark")).toBe("question");
    act(() => useManagedSessionStore.setState({ pendingAsks: {} }));
    expect(more.querySelector('[data-mark="question"]')).toBeNull();
    vi.restoreAllMocks();
  });

  it("+N wears no mark while every folded tab is a file's", async () => {
    barWidth = 250;
    await settle([DEV, DOC, "doc:acme:alpha/b.md"], DEV);
    expect(document.querySelector("[data-tile-tab-more] [data-mark]")).toBeNull();
  });
});
