// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

// ⌘⇧U keeps its id: it opens the story in the viewer from any tab. Outside a story or epic
// workspace it flashes the blocked-nav cue. ⌘⇧H (Toggle Story in Chat) is gone: an agent's chat
// pins no story.

const getActiveWorkspaceContextMock = vi.fn();
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  getActiveWorkspaceContext: () => getActiveWorkspaceContextMock(),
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

const flash = vi.hoisted(() => vi.fn());
vi.mock("@/features/viewer/lib/blocked-nav-cue", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/blocked-nav-cue")>()),
  flashBlockedNavForWorkspace: flash,
}));

import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useAgentInboxRailStore } from "@/features/viewer/stores/agent-inbox-rail-store";
import { matchShortcut } from "@/shared/hooks/use-shortcut-handler";
import { isMac } from "./keystroke";
import { SHORTCUT_ACTIONS } from "./registry";

const TEAM = "acme:widgets";
const SID = "sess1";
const STORY: Workspace = {
  id: "w1",
  kind: "story",
  cwd: "/w1",
  status: "ready",
  storyId: "BUG-142",
  storyFilePath: "/r/acme/widgets/stories/BUG-142.md",
};
const EPIC: Workspace = {
  id: "w2",
  kind: "epic",
  cwd: "/w2",
  status: "ready",
  epicDocPath: "/r/acme/widgets/stories/bug/README.md",
};

const action = (id: string) => {
  const found = SHORTCUT_ACTIONS.find((a) => a.id === id);
  if (!found) throw new Error(`${id} not registered`);
  return found;
};
const inViewer = () => action("viewer.toggle-story-hud-size").run();
const openDoc = vi.fn();

function on(workspace: Workspace, agent: string | null = "claude") {
  getActiveWorkspaceContextMock.mockReturnValue({ teamKey: TEAM, workspace });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: agent ? { [SID]: agent } : {},
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
  useViewerStore.setState({ openStoryDocForTeam: openDoc });
  selectActiveTerminalTabMock.mockReturnValue(SID);
  on(STORY);
});

describe("⌘⇧U: the story, from the keyboard", () => {
  it("keeps its id and key with its name and menu path; ⌘⇧H is no longer registered", () => {
    const viewer = action("viewer.toggle-story-hud-size");
    expect(viewer.defaultKeystroke).toBe("CmdOrCtrl+Shift+U");
    expect(viewer.label).toBe("Open Story in Viewer");
    expect(viewer.menuPath).toEqual(["View", "Open Story in Viewer"]);
    expect(viewer.scope).toBe("workspace");
    expect(SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-story-hud")).toBeUndefined();
  });

  it("⌘⇧U opens the story in the viewer from an agent tab or a shell tab", () => {
    useAgentInboxRailStore.getState().open(SID);
    inViewer();
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/BUG-142.md");
    on(STORY, null);
    inViewer();
    expect(openDoc).toHaveBeenCalledTimes(2);
  });

  it("an epic's key uses its README", () => {
    on(EPIC);
    useAgentInboxRailStore.getState().open(SID);
    inViewer();
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/bug/README.md");
  });

  it.each(["generic", "context", "root"] as const)(
    "in a %s workspace ⌘⇧U flashes the blocked-nav cue and opens nothing",
    (kind) => {
      on({ id: "w9", kind, cwd: "/w9", status: "ready" });
      useAgentInboxRailStore.getState().open(SID);
      inViewer();
      expect(flash).toHaveBeenCalledWith("w9", "pulse");
      expect(openDoc).not.toHaveBeenCalled();
    },
  );

  it("a person's rebinding of viewer.toggle-story-hud-size still fires it", () => {
    const id = "viewer.toggle-story-hud-size";
    const event = new KeyboardEvent("keydown", {
      key: "u",
      code: "KeyU",
      altKey: true,
      metaKey: isMac(),
      ctrlKey: !isMac(),
    });
    const gate = {
      settingsPanelOpen: false,
      hasActiveWorkspace: true,
      hasTeam: true,
      rowPopupFocused: false,
    };
    const matched = matchShortcut(event, { [id]: "CmdOrCtrl+Alt+U" }, gate);
    expect(matched?.id).toBe(id);
    useAgentInboxRailStore.getState().open(SID);
    matched!.run();
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/BUG-142.md");
  });
});
