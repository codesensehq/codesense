// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  setActiveTerminalTab: vi.fn(),
  expandTerminalOnOpen: vi.fn(),
  toggleTerminalWithFocus: vi.fn(),
  activateAndFocusTrayWorkspace: vi.fn(),
  focusTileBodyOwner: vi.fn(),
  reopenSoftClosedWorkspace: vi.fn(),
  showAgent: vi.fn(async () => ({ shown: "adopted" })),
  sendWorkspaceToArea: vi.fn(),
  revealDock: vi.fn(),
  revealAgentsListFor: vi.fn(),
  switchContext: vi.fn(),
  adoptTerminalSession: vi.fn(),
}));
const store = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
}));

vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: {
    getState: () => ({
      ...spies,
      activeWorkspace: { "org/team": "ws-main" },
      ...store.state,
    }),
  },
}));
vi.mock("@/features/viewer/lib/focus-cascade", () => ({
  toggleTerminalWithFocus: spies.toggleTerminalWithFocus,
  activateAndFocusTrayWorkspace: spies.activateAndFocusTrayWorkspace,
}));
vi.mock("@/shared/windows/bring-body", () => ({ focusTileBodyOwner: spies.focusTileBodyOwner }));
vi.mock("@/features/viewer/lib/show-agent", () => ({ showAgent: spies.showAgent }));
vi.mock("@/features/viewer/lib/agent-list-projection", () => ({
  useAgentListProjectionStore: {
    getState: () => ({ sessions: [{ handle: "h", sessionId: "s-1" }] }),
  },
}));

import type { AgentSessionRow } from "@/tauri/commands";

import { goToSession, openTabHere } from "./go-to-session";
import type { SessionPlace } from "./session-place";

const tab = (patch: Partial<Extract<SessionPlace, { kind: "tab" }>> = {}): SessionPlace => ({
  kind: "tab",
  teamKey: "org/team",
  workspaceId: "ws-1",
  tabId: "tab-1",
  tileKey: "tab-1",
  area: null,
  sessionId: "s-1",
  inBottom: false,
  showArea: false,
  minimized: false,
  ...patch,
});

const FORBIDDEN = [
  "expandTerminalOnOpen",
  "sendWorkspaceToArea",
  "adoptTerminalSession",
  "revealDock",
  "revealAgentsListFor",
  "switchContext",
] as const;
const noForbidden = () => {
  for (const name of FORBIDDEN) expect(spies[name], name).not.toHaveBeenCalled();
};

describe("goToSession", () => {
  beforeEach(() => {
    for (const spy of Object.values(spies)) spy.mockClear();
    store.state = {};
  });

  it("selects the tab, then activates and focuses its workspace, in main", () => {
    expect(goToSession(tab())).toBe("went");
    expect(spies.setActiveTerminalTab).toHaveBeenCalledWith("org/team", "tab-1", "ws-1");
    expect(spies.activateAndFocusTrayWorkspace).toHaveBeenCalledWith("org/team", "ws-1");
    expect(spies.toggleTerminalWithFocus).not.toHaveBeenCalled();
    noForbidden();
  });

  it("does the same for a workspace another slot shows, without moving it", () => {
    goToSession(tab({ area: "fourth" }));
    expect(spies.setActiveTerminalTab).toHaveBeenCalledOnce();
    expect(spies.activateAndFocusTrayWorkspace).toHaveBeenCalledOnce();
    expect(spies.toggleTerminalWithFocus).not.toHaveBeenCalled();
    noForbidden();
  });

  it("opens a tab in the bottom slot in the agent's own workspace, never showing that slot", () => {
    expect(goToSession(tab({ area: "bottom", inBottom: true }))).toBe("went");
    expect(spies.showAgent).toHaveBeenCalledWith(
      { handle: "h", sessionId: "s-1" },
      { inWorkspace: true },
    );
    expect(spies.toggleTerminalWithFocus).not.toHaveBeenCalled();
    expect(spies.setActiveTerminalTab).not.toHaveBeenCalled();
    noForbidden();
  });

  it("shows the only workspace slot, ⌘\\-hidden, exactly once through the toggle path", () => {
    goToSession(tab({ area: "bottom", showArea: true }));
    expect(spies.toggleTerminalWithFocus).toHaveBeenCalledOnce();
    expect(spies.toggleTerminalWithFocus).toHaveBeenCalledWith("org/team");
    expect(spies.setActiveTerminalTab).toHaveBeenCalledOnce();
    expect(spies.showAgent).not.toHaveBeenCalled();
    noForbidden();
  });

  it("leaves a bottom-slot tab whose session the roster lacks to Quick view", () => {
    expect(goToSession(tab({ area: "bottom", inBottom: true, sessionId: "gone" }))).toBe(
      "needs-view",
    );
    expect(spies.showAgent).not.toHaveBeenCalled();
    expect(spies.toggleTerminalWithFocus).not.toHaveBeenCalled();
  });

  it("brings a minimized workspace back as a tile of its own, without swapping the focused one", () => {
    goToSession(tab({ minimized: true }));
    expect(spies.reopenSoftClosedWorkspace).toHaveBeenCalledWith("org/team", "ws-1");
    noForbidden();
  });

  it("only raises another window, selecting nothing here", () => {
    expect(goToSession({ kind: "window", window: "satellite-2", tileKey: "tab-1" })).toBe("raised");
    expect(spies.focusTileBodyOwner).toHaveBeenCalledWith("tab-1");
    expect(spies.setActiveTerminalTab).not.toHaveBeenCalled();
    expect(spies.activateAndFocusTrayWorkspace).not.toHaveBeenCalled();
    noForbidden();
  });

  it("goes nowhere for a session with no tab, leaving Quick view to the row", () => {
    for (const place of [
      { kind: "no-tab" },
      { kind: "headless" },
      { kind: "offline", machine: "Studio" },
    ] as SessionPlace[]) {
      expect(goToSession(place)).toBe("needs-view");
    }
    expect(spies.setActiveTerminalTab).not.toHaveBeenCalled();
    noForbidden();
  });
});

describe("openTabHere", () => {
  beforeEach(() => {
    for (const spy of Object.values(spies)) spy.mockClear();
    store.state = {};
  });
  const row = { handle: "h", sessionId: "s1" } as AgentSessionRow;

  it("adopts into the workspace main's focused tile shows, staying in the team and leaving the terminal alone", async () => {
    await openTabHere(row, "org/team");
    expect(spies.showAgent).toHaveBeenCalledWith(row, {
      teamKey: "org/team",
      stayInTeam: true,
      keepTerminal: true,
      into: "ws-main",
    });
    noForbidden();
  });

  it("lets showAgent open a new tile when main has no workspace", async () => {
    store.state = { activeWorkspace: {} };
    await openTabHere(row, "org/team");
    const [, opts] = spies.showAgent.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(opts.into).toBeUndefined();
    expect(opts.keepTerminal).toBe(true);
  });
});
