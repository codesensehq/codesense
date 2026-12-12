// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import type { SessionListRow } from "@/tauri/commands";

const view = vi.hoisted(() => ({ choose: vi.fn() }));
vi.mock("../stores/agent-tile-view", () => ({ chooseAgentTileView: view.choose }));
const close = vi.hoisted(() => ({ restartTab: vi.fn() }));
vi.mock("./terminal-close", () => close);
const launcher = vi.hoisted(() => ({
  relaunch: vi.fn(async () => ({ ok: true }) as const),
  fresh: vi.fn(async (..._args: unknown[]) => ({ ok: true }) as const),
}));
vi.mock("@/shared/lib/agent-session-launcher", () => ({
  relaunchAgentInLiveShell: launcher.relaunch,
  relaunchAgentSession: launcher.fresh,
}));
const sheet = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/features/agents/lib/launch-sheet", () => ({ openLaunchSheet: sheet.open }));
const home = vi.hoisted(() => ({ of: vi.fn() }));
vi.mock("@/shared/stores/viewer-store", async (orig) => ({
  ...(await orig<typeof import("@/shared/stores/viewer-store")>()),
  selectSessionHome: home.of,
}));

import { useAgentListProjectionStore } from "./agent-list-projection";
import { freshAgentSession, openAgentCli, restartCrashedAgent } from "./agent-tile-actions";

const KEY = "agent:acme:default/dev";
const SID = "sid-dev";

beforeEach(() => {
  vi.clearAllMocks();
  useInboxSessionsStore.setState({
    sessions: [
      {
        handle: "_worker/acme/default/dev",
        sessionId: SID,
        state: "running",
        team: { org: "acme", team: "default" },
      } as unknown as SessionListRow,
    ],
  });
  useAgentStateStore.setState({ exitBySession: {}, launchBySession: {}, relaunchBySession: {} });
  useAgentListProjectionStore.setState({ sessions: null } as never);
  home.of.mockReturnValue({
    teamKey: "acme:default",
    workspaceId: "w-dev",
    tab: { id: SID, sessionId: SID, name: "dev" },
    workspace: { id: "w-dev", kind: "generic", cwd: "/repo" },
  });
});

describe("an agent tile's row actions", () => {
  it("Open its CLI shows the tile's CLI with the keyboard in it", () => {
    openAgentCli(KEY);
    expect(view.choose).toHaveBeenCalledWith(KEY, SID, "cli", "focus");
  });

  it("Restart launches the agent again in the shell it crashed in", () => {
    useAgentStateStore.setState({
      launchBySession: { [SID]: { line: "claude", agent: "claude", spec: {} as never } },
    });
    restartCrashedAgent(SID);
    expect(launcher.relaunch).toHaveBeenCalledWith(SID, "claude");
    expect(close.restartTab).not.toHaveBeenCalled();
  });

  it("Restart starts a new process in a tab whose process ended", () => {
    useAgentStateStore.setState({
      exitBySession: { [SID]: { code: 1 } as never },
      launchBySession: { [SID]: { line: "claude", agent: "claude", spec: {} as never } },
    });
    restartCrashedAgent(SID);
    expect(close.restartTab).toHaveBeenCalledWith("acme:default", "w-dev", SID);
    expect(launcher.relaunch).not.toHaveBeenCalled();
  });
});

describe("an ended agent's Start a fresh session", () => {
  const spec = { args: ["--model", "opus"] } as never;

  it("relaunches the agent in its tab as a new session, through the ended bar's Relaunch", () => {
    useAgentStateStore.setState({
      exitBySession: { [SID]: { code: 0 } as never },
      launchBySession: { [SID]: { line: "claude", agent: "claude", spec } },
    });
    freshAgentSession(SID)!();
    expect(launcher.fresh).toHaveBeenCalledWith(SID, spec, expect.any(Function));
    expect(launcher.relaunch).not.toHaveBeenCalled();
    expect(sheet.open).not.toHaveBeenCalled();
  });

  it("opens the launch sheet for a team workspace's agent, as the bar does", () => {
    useAgentListProjectionStore.setState({
      sessions: [{ sessionId: SID, agentRevision: "dev@1", displayName: "Dev" }],
    } as never);
    home.of.mockReturnValue({
      teamKey: "acme:default",
      workspaceId: "w-dev",
      tab: { id: SID, sessionId: SID, name: "dev" },
      workspace: { id: "w-dev", kind: "context" },
    });
    freshAgentSession(SID)!();
    expect(sheet.open).toHaveBeenCalledWith(
      expect.objectContaining({ teamKey: "acme:default", where: "team-workspace", name: "Dev" }),
    );
    expect(launcher.fresh).not.toHaveBeenCalled();
  });

  it("is not offered with no launch line known, or with no tab", () => {
    expect(freshAgentSession(SID)).toBeNull();
    useAgentStateStore.setState({
      launchBySession: { [SID]: { line: "claude", agent: "claude", spec } },
    });
    home.of.mockReturnValue(undefined);
    expect(freshAgentSession(SID)).toBeNull();
  });
});
