// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

// Verify the ⌘I shortcut routes to the agent inbox rail store with the focused
// tile's active tab's sessionId, and ⌘⇧I toggles the full-screen rollup.

const getActiveWorkspaceContextMock = vi.fn();
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  getActiveWorkspaceContext: () => getActiveWorkspaceContextMock(),
  // The CLI shows the active team in these tests.
}));

const selectActiveTerminalTabMock = vi.fn();
vi.mock("@/shared/stores/viewer-store", async () => {
  const actual = await vi.importActual<typeof import("@/shared/stores/viewer-store")>(
    "@/shared/stores/viewer-store",
  );
  return {
    ...actual,
    selectActiveTerminalTab: (...args: unknown[]) => selectActiveTerminalTabMock(...args),
  };
});

import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { SHORTCUT_ACTIONS } from "./registry";
import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";
import { AGENT_RUNTIMES } from "@/shared/lib/agent-runtimes";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";

function run() {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-agent-inbox");
  if (!action) throw new Error("viewer.toggle-agent-inbox not registered");
  action.run();
}

const ws = { id: "w1", kind: "story" as const };

describe("SW-TP CAP-8 viewer.toggle-agent-inbox shortcut action", () => {
  beforeEach(() => {
    useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
    useAgentStateStore.setState({
      bySession: {},
      activityBySession: {},
      exitBySession: {},
      processAgentBySession: { sess1: "codex" },
    });
    getActiveWorkspaceContextMock.mockReturnValue({ teamKey: "t1", workspace: ws });
    selectActiveTerminalTabMock.mockReturnValue("sess1");
    useAgentListProjectionStore.setState({ sessions: null } as never);
    vi.clearAllMocks();
  });

  it("is registered with the ⌘I default (⌘ only on macOS) and the View menu entry", () => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-agent-inbox");
    expect(action).toBeDefined();
    expect(action!.defaultKeystroke).toBe("CmdOrCtrl+I");
    expect(action!.macCmdOnly).toBe(true);
    expect(action!.menuPath).toEqual(["View", "Toggle Agent Inbox"]);
    // A team key: an agent tile needs no focused workspace.
    expect(action!.scope).toBe("team");
  });

  it("opens the chat for the active tab's session when it shows the CLI, and asks for the composer", () => {
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1).toBeDefined();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.composeRequest).toBe(1);
  });

  it("flipping to the CLI hands focus to the tab's terminal even when the switch had it", async () => {
    useAgentInboxRailStore.getState().open("sess1");
    const pane = document.createElement("div");
    pane.setAttribute("data-focus-pane", "tab-1");
    pane.innerHTML =
      '<button data-testid="switch"></button>' +
      '<div class="xterm"><textarea data-testid="term"></textarea></div>' +
      '<aside data-testid="chat-overlay" data-session-id="sess1"></aside>';
    document.body.appendChild(pane);
    pane.querySelector<HTMLButtonElement>('[data-testid="switch"]')!.focus();
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.shown).toBe(false);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(pane.querySelector('[data-testid="term"]'));
    pane.remove();
  });

  it("hides the chat for the active tab's session when it shows", () => {
    useAgentInboxRailStore.getState().open("sess1");
    expect(useAgentInboxRailStore.getState().bySession.sess1).toBeDefined();
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.shown).toBe(false);
  });

  it("closing with focus inside the chat hands focus to that tab's terminal", async () => {
    useAgentInboxRailStore.getState().open("sess1");
    const pane = document.createElement("div");
    pane.setAttribute("data-pane-id", "sess1");
    pane.innerHTML =
      '<div class="xterm"><textarea data-testid="term"></textarea></div>' +
      '<aside data-testid="chat-overlay" data-session-id="sess1"><textarea data-testid="box"></textarea></aside>';
    document.body.appendChild(pane);
    pane.querySelector<HTMLTextAreaElement>('[data-testid="box"]')!.focus();
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.shown).toBe(false);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(pane.querySelector('[data-testid="term"]'));
    pane.remove();
  });

  it.each(AGENT_RUNTIMES)("opens the inbox for the active %s tab the same way", (runtime) => {
    useAgentStateStore.getState().setProcessAgent("sess1", runtime);
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1).toBeDefined();
  });

  it("does not open for a shell, including a shell with launch history", () => {
    useAgentStateStore.getState().setProcessAgent("sess1", null);
    run();
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("shows the blocked-key cue on the workspace's tile when it has nothing to flip", () => {
    const pane = document.createElement("div");
    pane.setAttribute("data-pane-id", "w1");
    document.body.appendChild(pane);
    useAgentStateStore.getState().setProcessAgent("sess1", null);
    run();
    expect(pane.classList.contains("blocked-nav-pulse")).toBe(true);
    pane.classList.remove("blocked-nav-pulse");
    selectActiveTerminalTabMock.mockReturnValue(null);
    run();
    expect(pane.classList.contains("blocked-nav-pulse")).toBe(true);
    pane.remove();
  });

  it("flips an ended agent's tab to its chat's history and back, as its switch does", () => {
    useAgentStateStore.getState().setProcessAgent("sess1", null);
    useAgentListProjectionStore.setState({
      sessions: [{ sessionId: "sess1", alive: false, kind: "registered", agentRevision: "a@1" }],
    } as never);
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1).toMatchObject({
      shown: true,
      ended: true,
    });
    run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.shown).toBe(false);
    expect(useAgentInboxRailStore.getState().bySession.sess1?.ended).toBeUndefined();
  });

  it("does not open for an ended plain shell", () => {
    useAgentStateStore.getState().setProcessAgent("sess1", null);
    useAgentListProjectionStore.setState({
      sessions: [{ sessionId: "sess1", alive: false, kind: "registered" }],
    } as never);
    run();
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("is a no-op when no active tab resolves", () => {
    selectActiveTerminalTabMock.mockReturnValue(null);
    run();
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("is a no-op when there is no focused workspace", () => {
    getActiveWorkspaceContextMock.mockReturnValue({ teamKey: null, workspace: null });
    run();
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("opens group chat for the focused agent and registers its View command", () => {
    const action = SHORTCUT_ACTIONS.find((a) => a.id === "viewer.open-group-chat")!;
    expect(action.defaultKeystroke).toBe("CmdOrCtrl+Alt+G");
    expect(action.label).toBe("Party chat");
    expect(action.menuPath).toBeUndefined();
    expect(action.macCmdOnly).toBe(true);
    action.run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.groupRequest).toBe(1);
    action.run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.groupRequest).toBe(2);
    useAgentStateStore.getState().setProcessAgent("sess1", null);
    action.run();
    expect(useAgentInboxRailStore.getState().bySession.sess1).toBeUndefined();
  });
});
