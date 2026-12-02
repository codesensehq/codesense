// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

// ⌘⇧H and ⌘⇧U keep their ids: ⌘⇧H opens or closes the story pinned in the active agent tab's
// chat (a shell tab opens the story in the viewer), ⌘⇧U opens the story in the viewer from any
// tab. Outside a story or epic workspace both keys flash the blocked-nav cue.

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
const toggle = () => action("viewer.toggle-story-hud").run();
const inViewer = () => action("viewer.toggle-story-hud-size").run();
const openDoc = vi.fn();
const sheetOpen = (id = "w1") => useViewerStore.getState().storySheetOpen[id] === true;
const chatShown = () => useAgentInboxRailStore.getState().bySession[SID]?.shown === true;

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
  useViewerStore.setState({ storySheetOpen: {}, openStoryDocForTeam: openDoc });
  selectActiveTerminalTabMock.mockReturnValue(SID);
  on(STORY);
});

describe("⌘⇧H and ⌘⇧U: the story, from the keyboard", () => {
  it("keep their ids and keys with the new names and menu paths", () => {
    const pin = action("viewer.toggle-story-hud");
    expect(pin.defaultKeystroke).toBe("CmdOrCtrl+Shift+H");
    expect(pin.label).toBe("Toggle Story in Chat");
    expect(pin.menuPath).toEqual(["View", "Toggle Story in Chat"]);
    expect(pin.scope).toBe("workspace");
    const viewer = action("viewer.toggle-story-hud-size");
    expect(viewer.defaultKeystroke).toBe("CmdOrCtrl+Shift+U");
    expect(viewer.label).toBe("Open Story in Viewer");
    expect(viewer.menuPath).toEqual(["View", "Open Story in Viewer"]);
    expect(viewer.scope).toBe("workspace");
  });

  it("on an agent tab showing its chat, ⌘⇧H opens and closes the pinned story", () => {
    useAgentInboxRailStore.getState().open(SID);
    toggle();
    expect(sheetOpen()).toBe(true);
    expect(chatShown()).toBe(true);
    toggle();
    expect(sheetOpen()).toBe(false);
    expect(chatShown()).toBe(true);
  });

  it("on an agent tab showing its CLI, ⌘⇧H flips to the chat with the story open", () => {
    useAgentInboxRailStore.getState().open(SID);
    useAgentInboxRailStore.getState().close(SID);
    toggle();
    expect(chatShown()).toBe(true);
    expect(sheetOpen()).toBe(true);
    // Flipped there, a second press closes the story and stays on the chat.
    toggle();
    expect(sheetOpen()).toBe(false);
    expect(chatShown()).toBe(true);
  });

  it("before Ready an agent tab counts as one: from its CLI ⌘⇧H shows the chat with the story", () => {
    // A CLI started by hand that has not reported Ready: no chat entry yet.
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBeUndefined();
    toggle();
    expect(chatShown()).toBe(true);
    expect(sheetOpen()).toBe(true);
    expect(openDoc).not.toHaveBeenCalled();
  });

  it("on a shell tab in a story workspace, ⌘⇧H opens the story in the viewer", () => {
    on(STORY, null);
    toggle();
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/BUG-142.md");
    expect(sheetOpen()).toBe(false);
  });

  it("an epic's keys use its README", () => {
    on(EPIC, null);
    toggle();
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/bug/README.md");
    on(EPIC);
    useAgentInboxRailStore.getState().open(SID);
    toggle();
    expect(sheetOpen("w2")).toBe(true);
  });

  it("⌘⇧U opens the story in the viewer from an agent tab or a shell tab", () => {
    useAgentInboxRailStore.getState().open(SID);
    inViewer();
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/BUG-142.md");
    expect(sheetOpen()).toBe(false);
    on(STORY, null);
    inViewer();
    expect(openDoc).toHaveBeenCalledTimes(2);
  });

  it.each(["generic", "context", "root"] as const)(
    "in a %s workspace both keys flash the blocked-nav cue and change nothing",
    (kind) => {
      on({ id: "w9", kind, cwd: "/w9", status: "ready" });
      useAgentInboxRailStore.getState().open(SID);
      toggle();
      inViewer();
      expect(flash).toHaveBeenCalledTimes(2);
      expect(flash).toHaveBeenCalledWith("w9", "pulse");
      expect(openDoc).not.toHaveBeenCalled();
      expect(useViewerStore.getState().storySheetOpen).toEqual({});
    },
  );

  it("a story workspace with no tab to act on flashes for ⌘⇧H", () => {
    selectActiveTerminalTabMock.mockReturnValue(null);
    toggle();
    expect(flash).toHaveBeenCalledWith("w1", "pulse");
    expect(openDoc).not.toHaveBeenCalled();
  });

  it.each([
    ["viewer.toggle-story-hud", "CmdOrCtrl+Alt+H"],
    ["viewer.toggle-story-hud-size", "CmdOrCtrl+Alt+U"],
  ])("a person's rebinding of %s still fires it", (id, keystroke) => {
    const key = keystroke.endsWith("H") ? "h" : "u";
    const event = new KeyboardEvent("keydown", {
      key,
      code: `Key${key.toUpperCase()}`,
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
    const matched = matchShortcut(event, { [id]: keystroke }, gate);
    expect(matched?.id).toBe(id);
    useAgentInboxRailStore.getState().open(SID);
    matched!.run();
    if (id === "viewer.toggle-story-hud") expect(sheetOpen()).toBe(true);
    else expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/widgets/stories/BUG-142.md");
  });
});
