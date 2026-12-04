// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const seam = vi.hoisted(() => ({
  tiles: true,
  saveLayout: vi.fn(),
  posted: [] as { key?: string; text: string; kind: string; action?: { run: () => unknown } }[],
  closeAndKeep: vi.fn(async () => ({ closed: true, ended: [] })),
  focused: null as string | null,
  focusTileCell: vi.fn(),
  edit: vi.fn(),
  groupEdit: vi.fn(),
  teamKey: null as string | null,
}));

vi.mock("@/shared/lib/team-key", async (actual) => {
  const real = await actual<typeof import("@/shared/lib/team-key")>();
  return { ...real, getActiveTeamKey: () => seam.teamKey ?? real.getActiveTeamKey() };
});

vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  workspaceGroupEdit: seam.groupEdit,
}));

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => seam.tiles }));
vi.mock("@/shared/stores/layout-store-client", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: seam.saveLayout,
}));
vi.mock("@/shared/stores/status-line-store", async (actual) => ({
  ...(await actual<typeof import("@/shared/stores/status-line-store")>()),
  postStatusLine: (post: (typeof seam.posted)[number]) => {
    seam.posted.push(post);
    return seam.posted.length;
  },
}));
vi.mock("./focus-cascade", async (actual) => {
  const real = await actual<typeof import("./focus-cascade")>();
  return { ...real, activateAndFocusTrayWorkspace: vi.fn(real.activateAndFocusTrayWorkspace) };
});
vi.mock("./story-workspace-app", () => ({ closeAndKeepInApp: seam.closeAndKeep }));
vi.mock("./tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("./tile-key-actions")>()),
  focusedTileOf: () => seam.focused,
  focusTileCell: seam.focusTileCell,
}));

import {
  selectForegroundTileRoot,
  shownGroupsOf,
  useViewerStore,
  type Workspace,
} from "@/shared/stores/viewer-store";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import {
  closeAndKeepRow,
  deleteGroup,
  freeGroupName,
  GROUP_NAME_MAX,
  groupKeyOf,
  groupNameProblem,
  leaveGroupFor,
  leaveShown,
  placeInBottomSlot,
  nextFreeGroupKey,
  ONLY_GROUP,
  renameGroup,
  resetGroupMenuForTests,
  saveAsGroup,
  shownGroupId,
  switchToGroup,
  switchToGroupKey,
  tilesText,
} from "./group-menu";
import { activateAndFocusTrayWorkspace } from "./focus-cascade";
import { customRailKey, type WorkspaceGroup } from "./workspace-groups";

const TEAM = "acme:delivery";
const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
const row = (...ids: string[]): MosaicNode => ({
  kind: "split",
  axis: "row",
  children: ids.map(leaf),
  sizes: ids.map(() => 100 / ids.length),
});
const INBOX = "inbox:acme";
const USAGE = "dashboard:team:acme:delivery/usage";
const layout = (root: MosaicNode) => ({
  sizes: [],
  direction: "row" as const,
  preset: "custom" as const,
  root,
});

/** Today's groups, the ones tiles off shows; a flag-on edit never touches them. */
const TODAY: WorkspaceGroup[] = [{ id: "today", name: "Release checks", workspaceIds: [] }];
const TILES_ON = { ...useViewerStore.getState().terminalLayout, tiles: true };

/** The named groups, as the strip and the keys read them. */
const named = () => shownGroupsOf(useViewerStore.getState(), TEAM);

function seed(groups: WorkspaceGroup[], workspaces: Workspace[] = []) {
  useViewerStore.setState({
    terminalLayout: TILES_ON,
    workspaces: { [TEAM]: workspaces },
    softClosedWorkspaces: {},
    activeWorkspace: {},
    mruWorkspaceStack: {},
    trayMode: {},
    selectedEpicDirName: {},
    groupViewLeftByTeam: {},
    foregroundLayout: { [TEAM]: layout(row(INBOX, USAGE)) },
    foregroundLayoutByRail: {
      [TEAM]: {
        [customRailKey("triage")]: layout(row(INBOX)),
        [customRailKey("build")]: layout(row(INBOX, USAGE, "doc:acme:delivery/notes.md")),
      },
    },
    customGroupsByTeam: { [TEAM]: TODAY },
    namedGroupsByTeam: { [TEAM]: groups },
    editWorkspaceGroup: seam.edit as never,
    persistState: () => {},
  });
}

const TRIAGE = { id: "triage", name: "Morning triage", workspaceIds: [] };
const BUILD = { id: "build", name: "Build afternoon", workspaceIds: [] };

beforeEach(() => {
  seam.tiles = true;
  seam.posted.length = 0;
  seam.focused = null;
  vi.clearAllMocks();
  resetGroupMenuForTests();
  seed([TRIAGE, BUILD]);
});
afterEach(() => resetGroupMenuForTests());

describe("group names", () => {
  it("takes up to 40 characters and refuses an empty name", () => {
    expect(GROUP_NAME_MAX).toBe(40);
    expect(groupNameProblem("x".repeat(40))).toBeNull();
    expect(groupNameProblem("x".repeat(41))).toMatch(/40/);
    expect(groupNameProblem("   ")).toMatch(/name/);
  });

  it('gives a taken name " 2", then " 3", case aside', () => {
    expect(freeGroupName([TRIAGE], "Review")).toBe("Review");
    expect(freeGroupName([TRIAGE], "morning triage")).toBe("morning triage 2");
    expect(freeGroupName([TRIAGE, { ...BUILD, name: "Morning triage 2" }], "Morning triage")).toBe(
      "Morning triage 3",
    );
    // The group being renamed doesn't take its own name.
    expect(freeGroupName([TRIAGE], "Morning Triage", "triage")).toBe("Morning Triage");
  });

  it("keeps a suffixed name inside 40 characters", () => {
    const long = "x".repeat(40);
    expect(freeGroupName([{ ...TRIAGE, name: long }], long)).toBe(`${"x".repeat(38)} 2`);
  });
});

describe("group keys", () => {
  it("are positional: the Nth group holds ⌃⌘N, and none past nine", () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ ...TRIAGE, id: `g${i}`, name: `G${i}` }));
    expect(groupKeyOf(many, "g0")).toBe(1);
    expect(groupKeyOf(many, "g8")).toBe(9);
    expect(groupKeyOf(many, "g9")).toBeNull();
    expect(nextFreeGroupKey([TRIAGE])).toBe(2);
    expect(nextFreeGroupKey(many.slice(0, 9))).toBeNull();
  });
});

describe("Save as group", () => {
  it("copies the shown tiles into a new group, shows it and lists it on the next key", async () => {
    const before = selectForegroundTileRoot(useViewerStore.getState(), TEAM);
    expect(await saveAsGroup(TEAM, "Review")).toBeNull();
    const made = named().at(-1)!;
    expect(made.name).toBe("Review");
    expect(groupKeyOf(named(), made.id)).toBe(3);
    expect(shownGroupId(TEAM)).toBe(made.id);
    // Its tiles are the ones that showed, in their places.
    expect(selectForegroundTileRoot(useViewerStore.getState(), TEAM)).toEqual(before);
    // The copy is written to the new group's file.
    expect(seam.saveLayout).toHaveBeenCalledWith(
      { kind: "foreground", teamKey: TEAM, railKey: customRailKey(made.id) },
      before,
      { gesture: "group.saveAs" },
    );
  });

  it('names a taken name with " 2"', async () => {
    await saveAsGroup(TEAM, "Morning triage");
    expect(named().at(-1)!.name).toBe("Morning triage 2");
  });

  it("refuses a name over 40 characters and writes nothing", async () => {
    expect(await saveAsGroup(TEAM, "x".repeat(41))).toMatch(/40/);
    expect(named()).toEqual([TRIAGE, BUILD]);
  });
});

describe("Rename", () => {
  it("renames through the store, so every surface reads the new name", async () => {
    expect(await renameGroup(TEAM, "build", "Build evening")).toBeNull();
    expect(useViewerStore.getState().namedGroupsByTeam[TEAM]?.[1]?.name).toBe("Build evening");
  });

  it("follows Save as group's rules", async () => {
    await renameGroup(TEAM, "build", "Morning triage");
    expect(named()[1].name).toBe("Morning triage 2");
    expect(await renameGroup(TEAM, "build", "x".repeat(41))).toMatch(/40/);
  });
});

describe("switching", () => {
  it("shows the group in one store write and says how many tiles on the status line", async () => {
    const writes = vi.fn();
    const stop = useViewerStore.subscribe(writes);
    expect(await switchToGroupKey(TEAM, 2)).toBe(true);
    stop();
    expect(writes).toHaveBeenCalledTimes(1);
    expect(shownGroupId(TEAM)).toBe("build");
    expect(seam.posted).toEqual([{ key: "group", kind: "info", text: "3 tiles" }]);
  });

  it("does nothing for a key with no group", async () => {
    expect(await switchToGroupKey(TEAM, 3)).toBe(false);
    expect(shownGroupId(TEAM)).toBeNull();
    expect(seam.posted).toEqual([]);
  });

  it("returns focus to where it was in that group", async () => {
    seam.focused = USAGE;
    await switchToGroup(TEAM, "build");
    seam.focused = INBOX;
    await switchToGroup(TEAM, "triage");
    expect(seam.focusTileCell).not.toHaveBeenCalled();
    seam.focused = INBOX;
    await switchToGroup(TEAM, "build");
    expect(seam.focusTileCell).toHaveBeenLastCalledWith(TEAM, INBOX);
  });

  it("goes back to the view it left when a workspace outside the group is chosen", async () => {
    await switchToGroup(TEAM, "triage");
    leaveGroupFor(TEAM, "ws-1");
    expect(shownGroupId(TEAM)).toBeNull();
    expect(useViewerStore.getState().trayMode[TEAM]).toBe("flat");
  });

  it("places a workspace outside the group in the bottom slot by leaving the group first", async () => {
    seed([TRIAGE], [{ id: "ws-1", kind: "generic", cwd: "/repo", status: "ready" }]);
    seam.teamKey = TEAM;
    const shown = useViewerStore.getState();
    useViewerStore.setState({ terminalVisible: true, layoutMode: null });
    // The workspace's terminal, in its shown tile body.
    document.body.innerHTML = `<div data-xterm-host></div><div data-tile-body="ws-1" data-tile-shown="true"><div class="xterm"><textarea id="ws-1-terminal"></textarea></div></div>`;
    try {
      await switchToGroup(TEAM, "triage");
      placeInBottomSlot("ws-1");
      expect(shownGroupId(TEAM)).toBeNull();
      expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("ws-1");
      // Focus moves into the slot, to the workspace's terminal (AC 3).
      await vi.waitFor(() => expect(document.activeElement?.id).toBe("ws-1-terminal"));
    } finally {
      seam.teamKey = null;
      document.body.innerHTML = "";
      useViewerStore.setState({
        terminalVisible: shown.terminalVisible,
        layoutMode: shown.layoutMode,
      });
    }
  });

  it("places nothing with no context repo open", async () => {
    seed([TRIAGE], [{ id: "ws-1", kind: "generic", cwd: "/repo", status: "ready" }]);
    await switchToGroup(TEAM, "triage");
    vi.mocked(activateAndFocusTrayWorkspace).mockClear();
    // The active key with an org and no context repo: never "".
    seam.teamKey = "acme:_none";
    try {
      placeInBottomSlot("ws-1");
      expect(shownGroupId(TEAM)).toBe("triage");
      expect(activateAndFocusTrayWorkspace).not.toHaveBeenCalled();
    } finally {
      seam.teamKey = null;
    }
  });

  it("leaves a group that opened in a window of its own, for the view it left", async () => {
    await switchToGroup(TEAM, "triage");
    leaveShown(TEAM, customRailKey("triage"));
    expect(shownGroupId(TEAM)).toBeNull();
    expect(useViewerStore.getState().trayMode[TEAM]).toBe("flat");
  });

  it("leaves Home that opened in a window of its own, for the grouped view", () => {
    useViewerStore.getState().setTrayMode(TEAM, "flat");
    leaveShown(TEAM, null);
    expect(useViewerStore.getState().trayMode[TEAM]).toBe("grouped");
  });

  it("leaves nothing for a rail that is no file", () => {
    const before = useViewerStore.getState().trayMode[TEAM];
    leaveShown(TEAM, "epic-1");
    expect(useViewerStore.getState().trayMode[TEAM]).toBe(before);
  });

  it('says "1 tile" for one', () => {
    expect(tilesText(1)).toBe("1 tile");
    expect(tilesText(3)).toBe("3 tiles");
  });
});

describe("Delete", () => {
  it("deletes, moves later keys up, and its Undo puts every key back", async () => {
    await switchToGroup(TEAM, "triage");
    expect(await deleteGroup(TEAM, "triage")).toBeNull();
    expect(groupKeyOf(named(), "build")).toBe(1);
    // The view leaves the deleted group.
    expect(shownGroupId(TEAM)).toBeNull();
    const line = seam.posted.find((p) => p.kind === "undo")!;
    expect(line.text).toBe("Deleted Morning triage");
    await line.action!.run();
    expect(named().map((g) => g.id)).toEqual(["triage", "build"]);
    expect(groupKeyOf(named(), "build")).toBe(2);
    // Its tiles come back with it, and it shows again.
    expect(
      useViewerStore.getState().foregroundLayoutByRail[TEAM]?.[customRailKey("triage")]?.root,
    ).toEqual(row(INBOX));
    expect(shownGroupId(TEAM)).toBe("triage");
  });

  it("refuses the only group and says why on the status line", async () => {
    seed([TRIAGE]);
    expect(await deleteGroup(TEAM, "triage")).toBe(ONLY_GROUP);
    expect(ONLY_GROUP).toBe("Can't delete the only group");
    expect(named()).toEqual([TRIAGE]);
    expect(seam.posted).toEqual([{ key: "group", kind: "info", text: ONLY_GROUP }]);
  });
});

describe("focus and the active workspace", () => {
  const ws = (id: string): Workspace =>
    ({ id, kind: "story", cwd: `/w/${id}`, status: "ready" }) as Workspace;
  const STORIES = { id: "stories", name: "Stories", workspaceIds: ["ws-b", "ws-c"] };

  it("a switch into a workspace group makes its member used last the active workspace", async () => {
    seed([TRIAGE, STORIES], [ws("ws-a"), ws("ws-b"), ws("ws-c")]);
    useViewerStore.setState({
      activeWorkspace: { [TEAM]: "ws-a" },
      mruWorkspaceStack: { [TEAM]: ["ws-a", "ws-c", "ws-b"] },
      foregroundLayoutByRail: {
        [TEAM]: { [customRailKey("stories")]: layout(row("ws-b", "ws-c")) },
      },
    });
    expect(await switchToGroup(TEAM, "stories")).toBe(true);
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("ws-c");
  });

  it("a switch back to a group goes back to its member it was on", async () => {
    seed([TRIAGE, STORIES], [ws("ws-a"), ws("ws-b"), ws("ws-c")]);
    useViewerStore.setState({ mruWorkspaceStack: { [TEAM]: ["ws-c"] } });
    await switchToGroup(TEAM, "stories");
    seam.focused = "ws-b";
    await switchToGroup(TEAM, "triage");
    await switchToGroup(TEAM, "stories");
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("ws-b");
  });

  it("a switch back never restores focus onto a workspace tile outside the group", async () => {
    seed([TRIAGE, STORIES], [ws("ws-a"), ws("ws-b"), ws("ws-c")]);
    // ws-a's tile shows in the group's tiles, though it isn't a member.
    const stories = customRailKey("stories");
    useViewerStore.setState({
      mruWorkspaceStack: { [TEAM]: ["ws-c", "ws-a"] },
      railKeyByWorkspaceId: { [TEAM]: { "ws-a": stories, "ws-b": stories, "ws-c": stories } },
      foregroundLayoutByRail: { [TEAM]: { [stories]: layout(row("ws-a", "ws-b", "ws-c")) } },
    });
    await switchToGroup(TEAM, "stories");
    seam.focused = "ws-a";
    await switchToGroup(TEAM, "triage");
    seam.focusTileCell.mockClear();
    await switchToGroup(TEAM, "stories");
    expect(seam.focusTileCell).not.toHaveBeenCalledWith(TEAM, "ws-a");
    expect(useViewerStore.getState().activeWorkspace[TEAM]).toBe("ws-c");
    expect(shownGroupId(TEAM)).toBe("stories");
  });

  it("a leave because focus moved out of the group leaves focus where it went", async () => {
    seed([TRIAGE, STORIES], [ws("ws-a"), ws("ws-b")]);
    seam.focused = INBOX;
    await switchToGroup(TEAM, "triage");
    seam.focusTileCell.mockClear();
    seam.focused = "ws-a";
    leaveGroupFor(TEAM, "ws-a");
    expect(shownGroupId(TEAM)).toBeNull();
    expect(seam.focusTileCell).not.toHaveBeenCalled();
  });

  it("a member getting focus stays in the group", async () => {
    seed([TRIAGE, STORIES], [ws("ws-a"), ws("ws-b")]);
    await switchToGroup(TEAM, "stories");
    leaveGroupFor(TEAM, "ws-b");
    expect(shownGroupId(TEAM)).toBe("stories");
  });
});

describe("with tiles on, today's groups are never written", () => {
  it("Save as, Rename, Delete and its Undo leave today's groups and their edit alone", async () => {
    expect(await saveAsGroup(TEAM, "Review")).toBeNull();
    const made = named().at(-1)!;
    expect(await renameGroup(TEAM, made.id, "Review 2")).toBeNull();
    expect(await deleteGroup(TEAM, made.id)).toBeNull();
    await seam.posted.find((p) => p.kind === "undo")!.action!.run();
    expect(named().map((g) => g.name)).toEqual(["Morning triage", "Build afternoon", "Review 2"]);
    expect(useViewerStore.getState().customGroupsByTeam[TEAM]).toBe(TODAY);
    expect(seam.edit).not.toHaveBeenCalled();
    expect(seam.groupEdit).not.toHaveBeenCalled();
  });
});

describe("Close and keep the workspace", () => {
  it("runs the workspace's close-and-keep", async () => {
    await closeAndKeepRow(TEAM, { id: "ws-1", storyId: "431" });
    expect(seam.closeAndKeep).toHaveBeenCalledWith(TEAM, "ws-1", "431");
  });
});
