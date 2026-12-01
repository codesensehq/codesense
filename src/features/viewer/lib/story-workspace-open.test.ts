// SPDX-License-Identifier: MIT
/** Opening a story workspace launches nothing: no agent, no shell, no launch sheet. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({ calls: [] as string[] }));
const sheet = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (orig) => ({
  ...(await orig<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async (cmd: string) => {
    host.calls.push(cmd);
    return null;
  }),
}));
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  resolveStoryPath: async () => ({ team: "delivery" }),
}));
vi.mock("@/shared/stores/layout-store-client", async (orig) => ({
  ...(await orig<typeof import("@/shared/stores/layout-store-client")>()),
  readLayout: async () => null,
  saveLayout: async () => {},
}));
vi.mock("@/shared/lib/scan-team-pipeline-tree", () => ({
  scanTeamPipelineTree: async () => ({ files: { "431": "/acme/delivery/content/431.md" } }),
}));
vi.mock("@/shared/lib/pipeline-graph/resolve-story-file-path", async (orig) => ({
  ...(await orig<typeof import("@/shared/lib/pipeline-graph/resolve-story-file-path")>()),
  storyFilePathFromTree: (tree: { files: Record<string, string> }, id: string) =>
    tree.files[id] ?? null,
}));
vi.mock("@/features/agents/lib/launch-sheet", () => ({ openLaunchSheet: sheet.open }));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { openStoryWorkspaceInApp } from "./story-workspace-app";
import { sampleDayRows } from "./story-workspace.test-util";

const TEAM = "acme:delivery";
const LAUNCHES = /launch|spawn|pty|agent_start|create_session|run_in_terminal/i;

const opened = vi.fn(async (teamKey: string, path: string, ..._rest: unknown[]) => {
  const id = path.replace(/^.*\//, "").replace(/\.md$/, "");
  useViewerStore.setState((s) => ({
    workspaces: {
      ...s.workspaces,
      [teamKey]: [
        ...(s.workspaces[teamKey] ?? []),
        { id, kind: "story", storyId: "431", storyFilePath: path } as unknown as Workspace,
      ],
    },
  }));
  return "/ctx/431";
});

beforeEach(() => {
  vi.clearAllMocks();
  host.calls = [];
  useOrgStore.setState({ activeOrgSlug: "acme" });
  useInboxSessionsStore.setState({ sessions: sampleDayRows() });
  useViewerStore.setState({
    workspaces: {},
    softClosedWorkspaces: {},
    openOrFocusStoryWorkspace: opened as never,
  });
});

describe("opening a story workspace", () => {
  it("opens the workspace with no first shell and starts no agent or launch sheet", async () => {
    const open = await openStoryWorkspaceInApp("431");
    expect(open).toMatchObject({ teamKey: TEAM, laidOut: "built-in" });
    expect(opened).toHaveBeenCalledTimes(1);
    // The sixth argument is `spawnFirstTerminal`: a local cold open spawns no shell.
    expect(opened.mock.calls[0][5]).toBe(false);
    expect(sheet.open).not.toHaveBeenCalled();
    expect(host.calls.filter((cmd) => LAUNCHES.test(cmd))).toEqual([]);
  });

  it("a second open makes no second workspace and launches nothing", async () => {
    await openStoryWorkspaceInApp("431");
    const again = await openStoryWorkspaceInApp("431");
    expect(again).toMatchObject({ teamKey: TEAM, laidOut: null });
    expect(opened).toHaveBeenCalledTimes(1);
    expect(useViewerStore.getState().workspaces[TEAM]).toHaveLength(1);
    expect(sheet.open).not.toHaveBeenCalled();
    expect(host.calls.filter((cmd) => LAUNCHES.test(cmd))).toEqual([]);
  });
});
