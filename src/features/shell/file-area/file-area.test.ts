// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const keys = vi.hoisted(() => ({
  on: true,
  inTiles: new Set<string>(),
  hidden: new Map<string, { id: string }>(),
  refocusTileCell: vi.fn(),
  forgetFileTileState: vi.fn(),
  openFileInTiles: vi.fn(() => true),
  openKeyInTiles: vi.fn(() => true),
}));
const closed = vi.hoisted(() => ({ list: [] as unknown[] }));
const close = vi.hoisted(() => ({ result: { closed: true } as { closed: boolean } }));

vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  tileKeysOn: () => keys.on,
  fileTileKeyOf: (teamKey: string, path: string) => `doc:${teamKey}/${path.split("/").pop()}`,
  teamFileKeyOfPrivate: () => null,
  isKeyInTiles: (_scope: string, key: string) => keys.inTiles.has(key),
  hiddenWorkspaceHolding: (_team: string, key: string) => keys.hidden.get(key) ?? null,
  openFileInTiles: keys.openFileInTiles,
  openKeyInTiles: keys.openKeyInTiles,
  forgetFileTileState: keys.forgetFileTileState,
  refocusTileCell: keys.refocusTileCell,
  setLayoutRestoredListener: vi.fn(),
}));
vi.mock("@/shared/stores/layout-store-client", async (original) => ({
  ...(await original<typeof import("@/shared/stores/layout-store-client")>()),
  closedOf: () => closed.list,
}));
vi.mock("@/shared/tiling/tile-before-close", async (original) => ({
  ...(await original<typeof import("@/shared/tiling/tile-before-close")>()),
  beforeClose: () => Promise.resolve(close.result),
}));
vi.mock("@/shared/lib/team-key", async (original) => ({
  ...(await original<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => TEAM,
}));

import { useFileAreaExpand } from "@/shared/stores/file-area-expand";
import { EMPTY_FILE_AREA } from "@/shared/stores/file-area-state";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { nextLayoutUndo } from "@/shared/tiling/layout-undo";

import {
  activateFileAreaTab,
  closeFileArea,
  closeFileAreaTab,
  closeFocusedFileAreaTab,
  openNavFileInFileArea,
  openPageInFileArea,
  reopenFileAreaTab,
  resetFileAreaForTests,
  resetFileAreaWidth,
  setFileAreaHidden,
  setFileAreaSide,
  setFileAreaSplit,
  showInWorkspace,
  toggleFileArea,
  toggleFileAreaExpanded,
} from "./file-area";

const TEAM = "acme/widgets:default";
const ROOT = "/orgs/acme/widgets/default/content";
const key = (name: string) => `doc:${TEAM}/${name}`;
const area = () => useViewerStore.getState().fileArea;

/** Main's slot on and one workspace open: the area takes nav opens. */
function mainWithWorkspace({ mainSlot = true, workspaces = 1 } = {}) {
  const s = useViewerStore.getState();
  useViewerStore.setState({
    fileArea: EMPTY_FILE_AREA,
    terminalLayout: { ...s.terminalLayout, bottomSlot: true, mainSlot },
    workspaces: {
      [TEAM]: Array.from({ length: workspaces }, (_, i) => ({ id: `ws:${i}` })) as never,
    },
  });
}

beforeEach(() => {
  keys.on = true;
  keys.inTiles.clear();
  keys.hidden.clear();
  keys.refocusTileCell.mockClear();
  keys.forgetFileTileState.mockClear();
  keys.openFileInTiles.mockClear();
  keys.openKeyInTiles.mockClear();
  closed.list = [];
  close.result = { closed: true };
  resetFileAreaForTests();
  useTileFocus.setState({ byTeam: {} });
  vi.spyOn(useViewerStore.getState(), "persistState");
  mainWithWorkspace();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("a nav file click", () => {
  it("opens the file area on the file, saved with the window and in no layout undo", () => {
    expect(openNavFileInFileArea(TEAM, `${ROOT}/a.md`)).toBe(true);
    expect(area()).toEqual({
      tabs: [key("a.md")],
      active: key("a.md"),
      split: null,
      side: "left",
      hidden: false,
    });
    expect(useViewerStore.getState().persistState).toHaveBeenCalled();
    expect(nextLayoutUndo(`foreground:${TEAM}`)).toBeNull();
    expect(useViewerStore.getState().foregroundLayout[TEAM]).toBeUndefined();
  });

  it("opens on the left, and the side and width actions keep the tabs", () => {
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    expect(area().side).toBe("left");
    setFileAreaSplit(0.7);
    setFileAreaSide("right");
    expect(area()).toMatchObject({ tabs: [key("a.md")], side: "right", split: 0.7 });
    setFileAreaSide("left");
    expect(area().side).toBe("left");
    resetFileAreaWidth();
    expect(area()).toMatchObject({ tabs: [key("a.md")], split: null });
  });

  it("closes every tab of the area, and stops at a tab that stays", async () => {
    for (const name of ["a.md", "b.md"]) openNavFileInFileArea(TEAM, `${ROOT}/${name}`);
    close.result = { closed: false } as never;
    await closeFileArea();
    expect(area().tabs).toHaveLength(2);
    close.result = { closed: true };
    await closeFileArea();
    expect(area().tabs).toEqual([]);
  });

  it("adds a tab after the shown one, and shows a file already a tab", () => {
    for (const name of ["a.md", "b.md", "c.md"]) openNavFileInFileArea(TEAM, `${ROOT}/${name}`);
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    expect(area().tabs).toEqual([key("a.md"), key("b.md"), key("c.md")]);
    expect(area().active).toBe(key("a.md"));
    openNavFileInFileArea(TEAM, `${ROOT}/d.md`);
    expect(area().tabs).toEqual([key("a.md"), key("d.md"), key("b.md"), key("c.md")]);
  });

  it("starts a file open nowhere clean, and leaves one a workspace off screen holds as it is", () => {
    keys.hidden.set(key("held.md"), { id: "ws:1" });
    openNavFileInFileArea(TEAM, `${ROOT}/held.md`);
    openNavFileInFileArea(TEAM, `${ROOT}/new.md`);
    expect(keys.forgetFileTileState.mock.calls).toEqual([[key("new.md"), "area"]]);
  });

  it("focuses a file a tile on screen holds there, and opens nothing here", () => {
    keys.inTiles.add(key("held.md"));
    expect(openNavFileInFileArea(TEAM, `${ROOT}/held.md`)).toBe(true);
    expect(keys.openFileInTiles).toHaveBeenCalledWith(TEAM, `${ROOT}/held.md`, undefined);
    expect(area()).toEqual(EMPTY_FILE_AREA);
  });

  it("shows a file already a tab here, though a tile on screen holds it too", () => {
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    openNavFileInFileArea(TEAM, `${ROOT}/b.md`);
    keys.inTiles.add(key("a.md"));
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    expect(keys.openFileInTiles).not.toHaveBeenCalled();
    expect(area()).toMatchObject({ tabs: [key("a.md"), key("b.md")], active: key("a.md") });
  });

  it("opens a file only a workspace off screen holds here too, and switches no workspace", () => {
    keys.hidden.set(key("held.md"), { id: "ws:1" });
    const activate = vi.spyOn(useViewerStore.getState(), "activateTrayWorkspace");
    expect(openNavFileInFileArea(TEAM, `${ROOT}/held.md`)).toBe(true);
    expect(area()).toMatchObject({ tabs: [key("held.md")], active: key("held.md") });
    expect(keys.openFileInTiles).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
  });

  it("opens the area with no workspace open", () => {
    mainWithWorkspace({ workspaces: 0 });
    expect(openNavFileInFileArea(TEAM, `${ROOT}/a.md`)).toBe(true);
    expect(area()).toMatchObject({ tabs: [key("a.md")], active: key("a.md") });
  });

  it.each([
    ["the tile keys are off", () => (keys.on = false)],
    ["main's slot is off", () => mainWithWorkspace({ mainSlot: false })],
  ])("opens as today when %s", (_name, arrange) => {
    arrange();
    expect(openNavFileInFileArea(TEAM, `${ROOT}/a.md`)).toBe(false);
    expect(area()).toEqual(EMPTY_FILE_AREA);
  });
});

describe("a page that opens in the file area", () => {
  it("opens as a tab beside the nav files, and shows its tab again rather than adding a second", () => {
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    expect(openPageInFileArea(TEAM, "page:settings", true)).toBe(true);
    expect(openPageInFileArea(TEAM, "page:agents", true)).toBe(true);
    expect(area().tabs).toEqual([key("a.md"), "page:settings", "page:agents"]);
    openPageInFileArea(TEAM, "page:settings", true);
    expect(area().tabs).toEqual([key("a.md"), "page:settings", "page:agents"]);
    expect(area().active).toBe("page:settings");
  });

  it("opens the area when it is closed, and focuses a page a tile on screen holds there", () => {
    openPageInFileArea(TEAM, "page:machines", false);
    expect(area()).toMatchObject({ tabs: ["page:machines"], active: "page:machines" });
    keys.inTiles.add("page:agents");
    openPageInFileArea(TEAM, "page:agents", true);
    expect(keys.openKeyInTiles).toHaveBeenCalledWith(TEAM, "page:agents", { focus: true });
    expect(area().tabs).toEqual(["page:machines"]);
  });

  it.each([
    ["the tile keys are off", () => (keys.on = false)],
    ["main's slot is off", () => mainWithWorkspace({ mainSlot: false })],
  ])("opens as today when %s", (_name, arrange) => {
    arrange();
    expect(openPageInFileArea(TEAM, "page:settings", true)).toBe(false);
    expect(area()).toEqual(EMPTY_FILE_AREA);
  });
});

describe("Show in ‹workspace›", () => {
  it("switches main to the workspace and focuses the file's tab there", () => {
    const activate = vi
      .spyOn(useViewerStore.getState(), "activateTrayWorkspace")
      .mockReturnValue(true);
    showInWorkspace(TEAM, "ws:1", key("held.md"));
    expect(activate).toHaveBeenCalledWith(TEAM, "ws:1");
    expect(keys.openKeyInTiles).toHaveBeenCalledWith(TEAM, key("held.md"));
    expect(activate.mock.invocationCallOrder[0]).toBeLessThan(
      keys.openKeyInTiles.mock.invocationCallOrder[0]!,
    );
  });
});

describe("closing the file area's tabs", () => {
  beforeEach(() => {
    for (const name of ["a.md", "b.md", "c.md"]) openNavFileInFileArea(TEAM, `${ROOT}/${name}`);
  });

  it("a shown tab hands over to its left neighbour, else its right", async () => {
    useViewerStore.setState({ fileArea: { ...area(), active: key("b.md") } });
    await closeFileAreaTab(key("b.md"));
    expect(area()).toMatchObject({ tabs: [key("a.md"), key("c.md")], active: key("a.md") });
    await closeFileAreaTab(key("a.md"));
    expect(area()).toMatchObject({ tabs: [key("c.md")], active: key("c.md") });
  });

  it("the last tab closes the area, keeps its width and focuses main's tile focused before", async () => {
    setFileAreaSplit(0.4);
    useTileFocus.getState().focusTile(TEAM, "ws:0");
    useTileFocus.getState().blurTiles(TEAM);
    for (const name of ["a.md", "b.md", "c.md"]) await closeFileAreaTab(key(name));
    expect(area()).toEqual({ tabs: [], active: null, split: 0.4, side: "left", hidden: false });
    expect(keys.refocusTileCell).toHaveBeenCalledTimes(1);
    expect(keys.refocusTileCell).toHaveBeenCalledWith(TEAM, "ws:0");
  });

  it("a closed tab leaves the state of a copy a workspace off screen holds", async () => {
    keys.hidden.set(key("a.md"), { id: "ws:1" });
    keys.forgetFileTileState.mockClear();
    await closeFileAreaTab(key("a.md"));
    await closeFileAreaTab(key("b.md"));
    expect(keys.forgetFileTileState.mock.calls).toEqual([[key("b.md"), "area"]]);
  });

  it("a declined close keeps the tab", async () => {
    close.result = { closed: false };
    await closeFileAreaTab(key("a.md"));
    expect(area().tabs).toHaveLength(3);
    expect(reopenFileAreaTab()).toBe(false);
  });

  it("a pill pressed shows its tab and takes focus there, so ⌘W and the focus edge follow", async () => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => (cb(0), 0));
    document.body.innerHTML = `<button id="elsewhere">x</button>
      <div data-file-area><div data-tile-body data-tile-shown="true"><div data-tile-frame="file-area">
        <button role="tab" aria-selected="true" id="shown">b</button></div></div></div>`;
    document.getElementById("elsewhere")!.focus();
    expect(closeFocusedFileAreaTab()).toBe(false);
    activateFileAreaTab(key("b.md"));
    expect(area().active).toBe(key("b.md"));
    expect(document.activeElement?.id).toBe("shown");
    expect(closeFocusedFileAreaTab()).toBe(true);
    await vi.waitFor(() => expect(area().tabs).not.toContain(key("b.md")));
  });

  it("⌘W closes the shown tab only with focus in the area", async () => {
    expect(closeFocusedFileAreaTab()).toBe(false);
    document.body.innerHTML = `<div data-file-area><button id="in">x</button></div>`;
    document.getElementById("in")!.focus();
    expect(closeFocusedFileAreaTab()).toBe(true);
    await vi.waitFor(() => expect(area().tabs).not.toContain(key("c.md")));
  });
});

describe("⇧⌘T", () => {
  beforeEach(() => openNavFileInFileArea(TEAM, `${ROOT}/a.md`));

  it("reopens the area's last closed tab, and the area with it", async () => {
    await closeFileAreaTab(key("a.md"));
    expect(area().tabs).toEqual([]);
    expect(reopenFileAreaTab()).toBe(true);
    expect(area()).toMatchObject({ tabs: [key("a.md")], active: key("a.md") });
    expect(reopenFileAreaTab()).toBe(false);
  });

  it("leaves it to main when main closed something since", async () => {
    await closeFileAreaTab(key("a.md"));
    closed.list = [{ kind: "tab", tab: "notes:scratch" }];
    expect(reopenFileAreaTab()).toBe(false);
    // Main reopened its own: the area's close is the newest again.
    closed.list = [];
    expect(reopenFileAreaTab()).toBe(true);
  });
});

describe("hiding the area", () => {
  const openTwo = () => {
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    openNavFileInFileArea(TEAM, `${ROOT}/b.md`);
  };

  it("keeps its tabs while it is hidden, and ⌥⌘B shows it again", () => {
    openTwo();
    expect(setFileAreaHidden(true)).toBe(true);
    expect(area()).toMatchObject({ hidden: true, tabs: [key("a.md"), key("b.md")] });
    expect(toggleFileArea()).toBe(true);
    expect(area().hidden).toBe(false);
    expect(toggleFileArea()).toBe(true);
    expect(area().hidden).toBe(true);
  });

  it("does nothing with no workspace open, or no tab to hide", () => {
    expect(toggleFileArea()).toBe(false);
    openTwo();
    mainWithWorkspace({ workspaces: 0 });
    useViewerStore.setState({ fileArea: { ...area(), tabs: [key("a.md")], active: key("a.md") } });
    expect(toggleFileArea()).toBe(false);
    expect(area().hidden).toBe(false);
  });

  it("shows again on a nav file click, and a page open", () => {
    openTwo();
    setFileAreaHidden(true);
    openNavFileInFileArea(TEAM, `${ROOT}/c.md`);
    expect(area().hidden).toBe(false);
    setFileAreaHidden(true);
    openPageInFileArea(TEAM, "page:settings", false);
    expect(area().hidden).toBe(false);
  });

  it("goes back to main's tile when focus was in the area", () => {
    openTwo();
    const tab = document.createElement("button");
    tab.setAttribute("data-file-area", "");
    document.body.append(tab);
    tab.focus();
    useTileFocus.setState({ byTeam: { [TEAM]: { focused: "cell-1", last: "cell-1" } } as never });
    setFileAreaHidden(true);
    expect(keys.refocusTileCell).toHaveBeenCalledWith(TEAM, "cell-1");
  });
});

describe("expanding the area", () => {
  const expanded = () => useFileAreaExpand.getState().expanded;

  it("expands and restores, window-local and not saved", () => {
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    expect(expanded()).toBe(false);
    expect(toggleFileAreaExpanded()).toBe(true);
    expect(expanded()).toBe(true);
    expect(toggleFileAreaExpanded()).toBe(true);
    expect(expanded()).toBe(false);
    expect(area()).not.toHaveProperty("expanded");
  });

  it("does nothing with no tab, a hidden area, or no workspace beside it", () => {
    expect(toggleFileAreaExpanded()).toBe(false);
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    setFileAreaHidden(true);
    expect(toggleFileAreaExpanded()).toBe(false);
    setFileAreaHidden(false);
    mainWithWorkspace({ workspaces: 0 });
    useViewerStore.setState({ fileArea: { ...area(), tabs: [key("a.md")], active: key("a.md") } });
    expect(toggleFileAreaExpanded()).toBe(false);
    expect(expanded()).toBe(false);
  });
});
