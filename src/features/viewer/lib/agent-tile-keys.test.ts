// SPDX-License-Identifier: MIT
/**
 * ⌘I with tiles on, over the real stores: it flips the focused agent tile only, stays inert in a
 * focused file tile (a file being edited) and under a view override, and leaves a focused
 * workspace, a file tile the keyboard has left, or tiles off, to today's flip. Only the flag
 * read and the layout writes are faked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  installTerminalLayoutHarness,
  refetchTestLayout,
  seedTerminalTabs,
} from "@/test/terminal-layout-harness";
import type { SessionListRow } from "@/tauri/commands";

const backend = vi.hoisted(() => ({ tiles: true }));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  getTilesEnabled: vi.fn(async () => backend.tiles),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));
const flash = vi.hoisted(() => vi.fn());
vi.mock("./blocked-nav-cue", async (actual) => ({
  ...(await actual<typeof import("./blocked-nav-cue")>()),
  flashBlockedNavForWorkspace: flash,
}));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import {
  resetAgentTileViewsForTests,
  setAgentTileViewOverride,
  storedAgentTileView,
} from "../stores/agent-tile-view";
import { flipFocusedAgentTile, storyKeyOnFocusedAgentTile } from "./agent-tile-keys";
import { readTileKeysFlag, resetTileKeysForTests } from "./tile-key-actions";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import { workspaceKey } from "@/shared/lib/workspace-key";

installTerminalLayoutHarness();

const TEAM = "acme:default";
const DEV = "agent:acme:default/dev";
const QA = "agent:acme:default/qa";
const PLAN = "doc:acme:default/plan.md";
const ws = (id: string): Workspace => ({ id, kind: "generic", cwd: `/${id}`, status: "ready" });
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (name: string, sessionId: string) =>
  ({ handle: `_worker/acme/default/${name}`, sessionId, state: "running" }) as SessionListRow;
/** Puts keyboard focus in an input inside a new element carrying `attr`. */
function focusInto(attr: string, value = "") {
  const host = document.createElement("div");
  host.setAttribute(attr, value);
  const input = document.createElement("input");
  host.append(input);
  document.body.append(host);
  input.focus();
}
const shown = (sid: string) => useAgentInboxRailStore.getState().bySession[sid]?.shown === true;

function seed(focus: string) {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1")] },
    activeWorkspace: { [TEAM]: "w1" },
    foregroundLayout: {
      [TEAM]: {
        preset: "custom",
        root: {
          kind: "split",
          axis: "row",
          sizes: [25, 25, 25, 25],
          children: [leaf("w1"), leaf(DEV), leaf(QA), leaf(PLAN)],
        },
      },
    } as never,
    foregroundLayoutByRail: {},
  });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "default" });
  refetchTestLayout();
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
  useTileFocus.getState().focusTile(TEAM, focus);
}

beforeEach(async () => {
  backend.tiles = true;
  resetTilesEnabledForTests();
  resetTileKeysForTests();
  resetAgentTileViewsForTests();
  useViewerStore.getState().applyLayout({ kind: "tiles", on: true });
  await readTileKeysFlag();
  useInboxSessionsStore.setState({ sessions: [row("dev", "sid-dev"), row("qa", "sid-qa")] });
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sid-dev": "claude", "sid-qa": "claude" },
  });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
});
afterEach(() => {
  document.body.replaceChildren();
});

describe("⌘I with tiles on", () => {
  it("flips the focused agent tile Chat → CLI → Chat, and no other tile", () => {
    seed(DEV);
    expect(flipFocusedAgentTile()).toBe(true);
    expect(shown("sid-dev")).toBe(true);
    expect(storedAgentTileView(DEV)).toBe("chat");
    expect(flipFocusedAgentTile()).toBe(true);
    expect(shown("sid-dev")).toBe(false);
    expect(flipFocusedAgentTile()).toBe(true);
    expect(shown("sid-dev")).toBe(true);
    expect(shown("sid-qa")).toBe(false);
    expect(storedAgentTileView(QA)).toBeNull();
  });

  it("is inert in a focused file tile, a file being edited: no agent flips", () => {
    seed(PLAN);
    focusInto("data-tile-body", PLAN);
    expect(flipFocusedAgentTile()).toBe(true);
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("a file tile named only by the last focus, the keyboard elsewhere, is today's flip's", () => {
    seed(PLAN);
    focusInto("data-sidebar");
    expect(flipFocusedAgentTile()).toBe(false);
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("under a view override ⌘I changes nothing", () => {
    seed(DEV);
    setAgentTileViewOverride(DEV, "cli");
    expect(flipFocusedAgentTile()).toBe(true);
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
    expect(storedAgentTileView(DEV)).toBeNull();
  });

  it("an agent tile whose agent exited stays as it is", () => {
    useInboxSessionsStore.setState({
      sessions: [{ handle: "_worker/acme/default/dev", sessionId: null, state: "exited" } as never],
    });
    seed(DEV);
    expect(flipFocusedAgentTile()).toBe(true);
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });

  it("a focused workspace is today's flip's", () => {
    seed("w1");
    expect(flipFocusedAgentTile()).toBe(false);
  });

  it("flips an agent tile in a team with no workspace open, through the key itself", () => {
    seed(DEV);
    useViewerStore.setState({ workspaces: { [TEAM]: [] }, activeWorkspace: {} });
    const run = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-agent-inbox")!.run();
    run();
    expect(shown("sid-dev")).toBe(true);
    run();
    expect(shown("sid-dev")).toBe(false);
  });

  it("flips a live agent tile once its agent's running state, still being read, comes in", () => {
    useAgentStateStore.setState({ processAgentBySession: {} });
    seed(DEV);
    expect(flipFocusedAgentTile()).toBe(true);
    expect(storedAgentTileView(DEV)).toBe("chat");
    expect(shown("sid-dev")).toBe(false);
    useAgentStateStore.getState().setProcessAgent("sid-dev", "claude");
    expect(shown("sid-dev")).toBe(true);
  });

  it("a second ⌘I before the agent's state comes in keeps the CLI", () => {
    useAgentStateStore.setState({ processAgentBySession: {} });
    seed(DEV);
    flipFocusedAgentTile();
    flipFocusedAgentTile();
    expect(storedAgentTileView(DEV)).toBe("cli");
    useAgentStateStore.getState().setProcessAgent("sid-dev", "claude");
    expect(shown("sid-dev")).toBe(false);
  });

  it("shows the blocked-key cue on an agent tile with nothing to flip, never nothing", () => {
    const frame = document.createElement("div");
    frame.setAttribute("data-tile-frame", DEV);
    document.body.append(frame);
    useInboxSessionsStore.setState({
      sessions: [{ handle: "_worker/acme/default/dev", sessionId: null, state: "exited" } as never],
    });
    seed(DEV);
    expect(flipFocusedAgentTile()).toBe(true);
    expect(frame.classList.contains("blocked-nav-pulse")).toBe(true);
    // Its agent has gone: the session is listed, but its exit is in.
    frame.classList.remove("blocked-nav-pulse");
    useInboxSessionsStore.setState({ sessions: [row("dev", "sid-dev")] });
    useAgentStateStore.setState({
      processAgentBySession: {},
      exitBySession: { "sid-dev": { code: 0 } } as never,
    });
    expect(flipFocusedAgentTile()).toBe(true);
    expect(frame.classList.contains("blocked-nav-pulse")).toBe(true);
    expect(useAgentInboxRailStore.getState().bySession).toEqual({});
  });
});

describe("⌘I in a workspace a slot area shows, its own tree", () => {
  const OWN = workspaceKey(TEAM, ws("w2"));
  const run = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.toggle-agent-inbox")!.run();
  /** The foreground shows w1, active, beside a file tile; a slot area shows w2 with its own tree
   *  `root`. A tile is in one tree. */
  function seedOwn(root: MosaicNode) {
    seed("w1");
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), ws("w2")] },
      foregroundLayout: {
        [TEAM]: {
          preset: "custom",
          root: { kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w1"), leaf(PLAN)] },
        },
      } as never,
      workspaceTileLayout: { [OWN]: root },
    });
    refetchTestLayout();
  }

  it("flips the agent tile of that tree that holds the keyboard", () => {
    seedOwn({ kind: "split", axis: "row", sizes: [50, 50], children: [leaf("w2"), leaf(DEV)] });
    focusInto("data-tile-body", DEV);
    run();
    expect(shown("sid-dev")).toBe(true);
    run();
    expect(shown("sid-dev")).toBe(false);
  });

  it("flips that workspace's active agent tab, not the active workspace's", () => {
    seedOwn(leaf("w2"));
    seedTerminalTabs(TEAM, "w2", ["sid-qa"]);
    focusInto("data-tile-body", "w2");
    run();
    expect(shown("sid-qa")).toBe(true);
    run();
    expect(shown("sid-qa")).toBe(false);
  });
});

describe("with tiles off", () => {
  it("⌘I is today's flip, unchanged", async () => {
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seed(DEV);
    expect(flipFocusedAgentTile()).toBe(false);
    expect(shown("sid-dev")).toBe(false);
  });
});

describe("⌘⇧H and ⌘⇧U on a focused agent tile: its home's story", () => {
  const HOME: Workspace = {
    id: "home",
    kind: "story",
    cwd: "/home",
    status: "ready",
    storyFilePath: "/r/acme/default/stories/S-1.md",
  };
  const openDoc = vi.fn();
  const sheetOpen = () => useViewerStore.getState().storySheetOpen.home === true;
  function seedHome(home: Workspace = HOME) {
    seed(DEV);
    useViewerStore.setState({
      workspaces: { [TEAM]: [ws("w1"), home] },
      storySheetOpen: {},
      openStoryDocForTeam: openDoc,
    });
    seedTerminalTabs(TEAM, home.id, ["sid-dev"]);
    flash.mockClear();
    openDoc.mockClear();
  }

  it("on a tile showing its chat, ⌘⇧H opens and closes the home's story sheet", () => {
    seedHome();
    useAgentInboxRailStore.getState().open("sid-dev");
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(sheetOpen()).toBe(true);
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(sheetOpen()).toBe(false);
    expect(shown("sid-dev")).toBe(true);
  });

  it("on a tile showing its CLI, ⌘⇧H flips the tile to its chat with the story open", () => {
    seedHome();
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(shown("sid-dev")).toBe(true);
    expect(storedAgentTileView(DEV)).toBe("chat");
    expect(sheetOpen()).toBe(true);
  });

  it("under a CLI override ⌘⇧H opens nothing: the tile stays on its CLI and gets the cue", () => {
    seedHome();
    setAgentTileViewOverride(DEV, "cli");
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(sheetOpen()).toBe(false);
    expect(shown("sid-dev")).toBe(false);
    expect(flash).toHaveBeenCalledWith("home", "pulse");
  });

  it("under a chat override the tile shows its chat, so ⌘⇧H opens and closes the sheet there", () => {
    seedHome();
    setAgentTileViewOverride(DEV, "chat");
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(sheetOpen()).toBe(true);
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(sheetOpen()).toBe(false);
    expect(flash).not.toHaveBeenCalled();
  });

  it("a tile whose agent is not running opens the story in the viewer, as a shell tab does", () => {
    seedHome();
    useAgentStateStore.setState({ processAgentBySession: {} });
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/default/stories/S-1.md");
    expect(sheetOpen()).toBe(false);
    expect(shown("sid-dev")).toBe(false);
  });

  it("⌘⇧U opens the home's story in the viewer", () => {
    seedHome();
    expect(storyKeyOnFocusedAgentTile("viewer")).toBe(true);
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/default/stories/S-1.md");
    expect(sheetOpen()).toBe(false);
  });

  it("a tile whose home is no story or epic flashes the blocked-nav cue for both keys", () => {
    seedHome({ ...HOME, kind: "generic", storyFilePath: undefined });
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(true);
    expect(storyKeyOnFocusedAgentTile("viewer")).toBe(true);
    expect(flash).toHaveBeenCalledTimes(2);
    expect(openDoc).not.toHaveBeenCalled();
    expect(useViewerStore.getState().storySheetOpen).toEqual({});
    expect(shown("sid-dev")).toBe(false);
  });

  it("the View menu's two actions hand the keys to the focused agent tile", () => {
    seedHome();
    const run = (id: string) => SHORTCUT_ACTIONS.find((a) => a.id === id)!.run();
    run("viewer.toggle-story-hud");
    expect(shown("sid-dev")).toBe(true);
    expect(sheetOpen()).toBe(true);
    run("viewer.toggle-story-hud");
    expect(sheetOpen()).toBe(false);
    run("viewer.toggle-story-hud-size");
    expect(openDoc).toHaveBeenCalledWith(TEAM, "/r/acme/default/stories/S-1.md");
    expect(flash).not.toHaveBeenCalled();
  });

  it("a focused workspace, or tiles off, leaves the keys to the active tab", async () => {
    seedHome();
    useTileFocus.getState().focusTile(TEAM, "w1");
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(false);
    backend.tiles = false;
    resetTilesEnabledForTests();
    resetTileKeysForTests();
    await readTileKeysFlag();
    seedHome();
    expect(storyKeyOnFocusedAgentTile("toggle")).toBe(false);
    expect(sheetOpen()).toBe(false);
  });
});
