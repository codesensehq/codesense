// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const keys = vi.hoisted(() => ({
  on: true,
  inTiles: new Set<string>(),
  refocusTileCell: vi.fn(),
  forgetFileTileState: vi.fn(),
}));
const closed = vi.hoisted(() => ({ list: [] as unknown[] }));
const close = vi.hoisted(() => ({ result: { closed: true } as { closed: boolean } }));

vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  tileKeysOn: () => keys.on,
  fileTileKeyOf: (teamKey: string, path: string) => `doc:${teamKey}/${path.split("/").pop()}`,
  teamFileKeyOfPrivate: () => null,
  isKeyInTiles: (_scope: string, key: string) => keys.inTiles.has(key),
  forgetFileTileState: keys.forgetFileTileState,
  refocusTileCell: keys.refocusTileCell,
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

import { EMPTY_FILE_AREA } from "@/shared/stores/file-area-state";
import { useTileFocus } from "@/shared/stores/tile-focus";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { nextLayoutUndo } from "@/shared/tiling/layout-undo";

import {
  closeFileAreaTab,
  closeFocusedFileAreaTab,
  openNavFileInFileArea,
  reopenFileAreaTab,
  resetFileAreaForTests,
  setFileAreaSplit,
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
  keys.refocusTileCell.mockClear();
  keys.forgetFileTileState.mockClear();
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
    expect(area()).toEqual({ tabs: [key("a.md")], active: key("a.md"), split: null });
    expect(useViewerStore.getState().persistState).toHaveBeenCalled();
    expect(nextLayoutUndo(`foreground:${TEAM}`)).toBeNull();
    expect(useViewerStore.getState().foregroundLayout[TEAM]).toBeUndefined();
  });

  it("adds a tab after the shown one, and shows a file already a tab", () => {
    for (const name of ["a.md", "b.md", "c.md"]) openNavFileInFileArea(TEAM, `${ROOT}/${name}`);
    openNavFileInFileArea(TEAM, `${ROOT}/a.md`);
    expect(area().tabs).toEqual([key("a.md"), key("b.md"), key("c.md")]);
    expect(area().active).toBe(key("a.md"));
    openNavFileInFileArea(TEAM, `${ROOT}/d.md`);
    expect(area().tabs).toEqual([key("a.md"), key("d.md"), key("b.md"), key("c.md")]);
  });

  it("starts a file open nowhere clean, and leaves one a tile holds as it is", () => {
    keys.inTiles.add(key("held.md"));
    openNavFileInFileArea(TEAM, `${ROOT}/held.md`);
    openNavFileInFileArea(TEAM, `${ROOT}/new.md`);
    expect(keys.forgetFileTileState.mock.calls).toEqual([[key("new.md")]]);
  });

  it.each([
    ["the tile keys are off", () => (keys.on = false)],
    ["main's slot is off", () => mainWithWorkspace({ mainSlot: false })],
    ["no workspace is open", () => mainWithWorkspace({ workspaces: 0 })],
  ])("opens as today when %s", (_name, arrange) => {
    arrange();
    expect(openNavFileInFileArea(TEAM, `${ROOT}/a.md`)).toBe(false);
    expect(area()).toEqual(EMPTY_FILE_AREA);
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
    expect(area()).toEqual({ tabs: [], active: null, split: 0.4 });
    expect(keys.refocusTileCell).toHaveBeenCalledTimes(1);
    expect(keys.refocusTileCell).toHaveBeenCalledWith(TEAM, "ws:0");
  });

  it("a declined close keeps the tab", async () => {
    close.result = { closed: false };
    await closeFileAreaTab(key("a.md"));
    expect(area().tabs).toHaveLength(3);
    expect(reopenFileAreaTab()).toBe(false);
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
