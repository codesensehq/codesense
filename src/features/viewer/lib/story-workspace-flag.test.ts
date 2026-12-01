// SPDX-License-Identifier: MIT
/** Opening a story with tiles off takes today's path; with tiles on, the story's one workspace. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: false }));
const app = vi.hoisted(() => ({ open: vi.fn() }));
const files = vi.hoisted(() => ({ openFileInTeam: vi.fn() }));
const cmds = vi.hoisted(() => ({
  resolveStoryPath: vi.fn(async () => ({ storyFilePath: "/c/stories/AB-1.md", team: "web" })),
  readFile: vi.fn(async () => "---\ntype: story\nstory_id: AB-1\n---\n"),
}));

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { info: vi.fn() }) }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("@/features/viewer/lib/story-workspace-app", () => ({ openStoryWorkspaceInApp: app.open }));
vi.mock("@/shared/lib/open-file-in-team", () => files);
vi.mock("@/tauri/commands", async (orig) => ({
  ...(await orig<typeof import("@/tauri/commands")>()),
  ...cmds,
}));

import {
  openStoryDashboard,
  liveStoryDashboardDeps,
} from "@/features/dashboard/lib/open-story-dashboard";
import { openStory } from "@/features/inbox/actions";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

const OPENED = { teamKey: "acme:web", workspaceId: "ws-1", laidOut: "built-in" as const };

beforeEach(() => {
  vi.clearAllMocks();
  useOrgStore.setState({ activeOrgSlug: "acme" });
});

describe("openStory", () => {
  it("opens the story file as today with tiles off", async () => {
    flag.on = false;
    await openStory("AB-1");
    expect(app.open).not.toHaveBeenCalled();
    expect(files.openFileInTeam).toHaveBeenCalledWith({
      org: "acme",
      team: "web",
      path: "/c/stories/AB-1.md",
    });
  });

  it("opens the story's workspace with tiles on, and not the file", async () => {
    flag.on = true;
    app.open.mockResolvedValue(OPENED);
    await openStory("AB-1");
    expect(app.open).toHaveBeenCalledWith("AB-1");
    expect(files.openFileInTeam).not.toHaveBeenCalled();
  });

  it("falls back to the file when the workspace did not open", async () => {
    flag.on = true;
    app.open.mockResolvedValue(null);
    await openStory("AB-1");
    expect(files.openFileInTeam).toHaveBeenCalled();
  });
});

describe("View → Dashboard", () => {
  const live = () => {
    const open = vi.fn();
    useViewerStore.setState({ openStoryDocForTeam: open } as never);
    const deps = liveStoryDashboardDeps({
      teamKey: "acme:web",
      workspace: { kind: "story", storyFilePath: "/c/stories/AB-1.md" },
    } as never);
    return { deps, open };
  };

  it("opens the story file as today with tiles off", async () => {
    flag.on = false;
    const { deps, open } = live();
    await openStoryDashboard(deps);
    expect(app.open).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith("acme:web", "/c/stories/AB-1.md");
  });

  it("opens the focused story's workspace with tiles on", async () => {
    flag.on = true;
    app.open.mockResolvedValue(OPENED);
    const { deps, open } = live();
    await openStoryDashboard(deps);
    expect(app.open).toHaveBeenCalledWith("AB-1");
    expect(open).not.toHaveBeenCalled();
  });
});
