// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

// ⌥⌘G, "Party chat": with tiles on it opens the focused workspace's party chat (its room's Party
// tab) or says why it can't; with tiles off it opens the active agent tab's group pane, as before.

const flags = vi.hoisted(() => ({ tiles: true }));
// The Party tab opens through the tiles' own open (`openPartyTab` → `tryOpenKeyInTiles`).
const party = vi.hoisted(() => ({ open: vi.fn(() => "opened") }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => flags.tiles,
  tryOpenKeyInTiles: party.open,
}));

const toasts = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toasts }));

const context = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  getActiveWorkspaceContext: () => context.get(),
}));

const active = vi.hoisted(() => ({ tab: vi.fn() }));
vi.mock("@/shared/stores/viewer-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/viewer-store")>()),
  selectActiveTerminalTab: () => active.tab(),
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import type { Workspace } from "@/shared/stores/viewer-store";
import type { SessionListRow } from "@/tauri/commands";

import { SHORTCUT_ACTIONS } from "./registry";

const TEAM = "acme:delivery";
const STORY: Workspace = {
  id: "w-431",
  kind: "story",
  cwd: "/wt/431",
  status: "ready",
  storyId: "431",
};
const lead = {
  sessionId: "tab-lead",
  handle: "lead",
  state: "idle",
  story: "431",
  chatWorkspaceId: "story:431",
} as SessionListRow;

const action = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.open-group-chat")!;
const NO_MEMBER = "No agent has joined this workspace's party chat yet.";

beforeEach(() => {
  vi.clearAllMocks();
  flags.tiles = true;
  context.get.mockReturnValue({ teamKey: TEAM, workspace: STORY });
  active.tab.mockReturnValue("sess1");
  useInboxSessionsStore.setState({ sessions: [lead] });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
});

describe("⌥⌘G Party chat", () => {
  it("is labelled Party chat, has no menu path, and keeps its chord bound (no capability)", () => {
    const a = action();
    expect(a.label).toBe("Party chat");
    expect(a.menuPath).toBeUndefined();
    expect(a.capability).toBeUndefined();
    expect(a.defaultKeystroke).toBe("CmdOrCtrl+Alt+G");
  });

  it("with tiles on, opens the focused workspace's room once an agent has joined", () => {
    action().run();
    expect(party.open).toHaveBeenCalledWith(TEAM, "party:story:431", { empty: true });
    expect(toasts.info).not.toHaveBeenCalled();
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("with tiles on, opens it while the sessions are still loading", () => {
    useInboxSessionsStore.setState({ sessions: null });
    action().run();
    expect(party.open).toHaveBeenCalledWith(TEAM, "party:story:431", { empty: true });
    expect(toasts.info).not.toHaveBeenCalled();
  });

  it("with tiles on and no member yet, says so", () => {
    useInboxSessionsStore.setState({ sessions: [] });
    action().run();
    expect(party.open).not.toHaveBeenCalled();
    expect(toasts.info).toHaveBeenCalledWith(NO_MEMBER, { id: "party-chat" });
  });

  it("with tiles on in the root workspace, says it has no party chat", () => {
    context.get.mockReturnValue({
      teamKey: TEAM,
      workspace: { id: "root", kind: "root", cwd: "/", status: "ready" },
    });
    action().run();
    expect(party.open).not.toHaveBeenCalled();
    expect(toasts.info).toHaveBeenCalledWith("This workspace has no party chat.", {
      id: "party-chat",
    });
  });

  it("with tiles off, opens the active agent tab's group pane, and stays silent otherwise", () => {
    flags.tiles = false;
    useAgentStateStore.setState({ processAgentBySession: { sess1: "codex" } } as never);
    action().run();
    expect(useAgentInboxRailStore.getState().bySession.sess1?.groupRequest).toBe(1);
    useAgentStateStore.setState({ processAgentBySession: {} } as never);
    useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
    action().run();
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
    expect(party.open).not.toHaveBeenCalled();
    expect(toasts.info).not.toHaveBeenCalled();
  });
});
