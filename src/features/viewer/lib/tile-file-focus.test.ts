// SPDX-License-Identifier: MIT
/**
 * The focused file tile owns find and edit with tiles on: ⌘F docks find in the file its focused
 * tile shows and ⌘E edits a markdown file there; with no file tile focused (flag off, focus
 * outside the tiles, or a tile showing another kind) both return false and today's find and edit
 * run. ⌘⇧E exports the focused tile's file, never another. A frame's focus message focuses the tile holding that frame, and only that frame's.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tile = vi.hoisted(() => ({ focused: null as string | null }));
vi.mock("./tile-key-actions", () => ({ focusedTabTileOf: () => tile.focused }));
const pdf = vi.hoisted(() => ({ exportViewerToPdf: vi.fn(async () => {}) }));
vi.mock("./export-pdf", () => ({
  canExportToPdf: (path: string) => /\.(md|markdown|html?)$/i.test(path),
  exportViewerToPdf: pdf.exportViewerToPdf,
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";

import { isTileFileEditing, resetTileFileEditForTests } from "./tile-file-edit";
import {
  editFocusedFileTile,
  exportFocusedFileTile,
  focusedFileTileKey,
  openFindInFocusedFileTile,
  useFrameFocusesTile,
} from "./tile-file-focus";
import { resetTileFilePanelsForTests, useTileFilePanel } from "./tile-file-panels";

const TEAM = "acme:default";
const MD = "doc:acme:default/team-handbook.md";
const HTML = "doc:acme:default/board.html";
const SHELL = "shell:t1";

const findOpen = (key: string) => renderHook(() => useTileFilePanel(key, "find")).result.current;

beforeEach(() => {
  tile.focused = null;
  useTileCellTabs.setState({ byTeam: {} });
  useTileFocus.setState({ byTeam: {} });
  resetTileFilePanelsForTests();
  resetTileFileEditForTests();
  pdf.exportViewerToPdf.mockClear();
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("the focused file tile", () => {
  it("is the file the focused tile shows, its active tab", () => {
    tile.focused = MD;
    useTileCellTabs.setState({
      byTeam: { [TEAM]: new Map([[MD, { keys: [MD, HTML], active: HTML }]]) },
    });
    expect(focusedFileTileKey(TEAM)).toBe(HTML);
  });

  it("is none with no tile focused (flag off, or focus outside the tiles)", () => {
    expect(focusedFileTileKey(TEAM)).toBeNull();
    expect(openFindInFocusedFileTile(TEAM)).toBe(false);
    expect(editFocusedFileTile(TEAM)).toBe(false);
  });

  it("is none when the focused tile shows another kind", () => {
    tile.focused = SHELL;
    expect(focusedFileTileKey(TEAM)).toBeNull();
    expect(openFindInFocusedFileTile(TEAM)).toBe(false);
  });
});

describe("⌘F and ⌘E with a file tile focused", () => {
  it("⌘F docks find in the focused tile alone", () => {
    tile.focused = MD;
    expect(openFindInFocusedFileTile(TEAM)).toBe(true);
    expect(findOpen(MD)).toBe(true);
    expect(findOpen(HTML)).toBe(false);
  });

  it("⌘E edits a markdown file's tile", () => {
    tile.focused = MD;
    expect(editFocusedFileTile(TEAM)).toBe(true);
    expect(isTileFileEditing(MD)).toBe(true);
  });

  it("⌘E on an HTML file's tile is taken and edits nothing (an HTML file has no Edit)", () => {
    tile.focused = HTML;
    expect(editFocusedFileTile(TEAM)).toBe(true);
    expect(isTileFileEditing(HTML)).toBe(false);
  });
});

describe("⌘⇧E with a file tile focused", () => {
  const orgs = (org_root: string) =>
    useOrgStore.setState({ orgs: [{ slug: "acme", org_root }] } as never);
  afterEach(() => useOrgStore.setState({ orgs: [] } as never));

  it("exports the focused tile's file, as its ⋯ Export to PDF does", () => {
    orgs("/orgs/acme");
    tile.focused = MD;
    expect(exportFocusedFileTile(TEAM)).toBe(true);
    expect(pdf.exportViewerToPdf).toHaveBeenCalledTimes(1);
    const [filePath, contentPath] = pdf.exportViewerToPdf.mock.calls[0] as unknown as string[];
    expect(filePath).toMatch(/^\/orgs\/acme\/.*team-handbook\.md$/);
    expect(filePath.startsWith(contentPath)).toBe(true);
  });

  it("is taken but exports nothing until the tile's file is known, never another file", () => {
    tile.focused = MD;
    expect(exportFocusedFileTile(TEAM)).toBe(true);
    expect(pdf.exportViewerToPdf).not.toHaveBeenCalled();
  });

  it("returns false with no file tile focused, so today's export runs", () => {
    orgs("/orgs/acme");
    expect(exportFocusedFileTile(TEAM)).toBe(false);
    tile.focused = SHELL;
    expect(exportFocusedFileTile(TEAM)).toBe(false);
    expect(pdf.exportViewerToPdf).not.toHaveBeenCalled();
  });
});

describe("a click inside a frame", () => {
  function mountFrame(cell: string) {
    const host = document.createElement("div");
    host.setAttribute("data-tile-host-mount", "");
    const frameBox = document.createElement("div");
    frameBox.setAttribute("data-tile-frame", cell);
    // happy-dom gives an unloaded frame no window of its own: each frame here gets one.
    const frame = document.createElement("iframe");
    Object.defineProperty(frame, "contentWindow", { value: {} as Window });
    frameBox.appendChild(frame);
    host.appendChild(frameBox);
    document.body.appendChild(host);
    return frame;
  }
  const post = (source: Window | null, type: string) => {
    const event = new Event("message");
    Object.defineProperties(event, { data: { value: { type } }, source: { value: source } });
    window.dispatchEvent(event);
  };
  const focused = () => focusOfTeam(useTileFocus.getState().byTeam, TEAM).focused;

  it("focuses the tile holding the frame when the frame reports its focus", () => {
    const frame = mountFrame(HTML);
    renderHook(() => useFrameFocusesTile(frame, TEAM));
    post(frame.contentWindow, "codesense:frame-focus");
    expect(focused()).toBe(HTML);
  });

  it("ignores another frame's focus and any other message", () => {
    const frame = mountFrame(HTML);
    const other = mountFrame(MD);
    renderHook(() => useFrameFocusesTile(frame, TEAM));
    post(other.contentWindow, "codesense:frame-focus");
    post(frame.contentWindow, "codesense:scroll");
    expect(focused()).toBeNull();
  });

  it("focuses nothing for a frame in a hidden team", () => {
    const frame = mountFrame(HTML);
    (frame.closest("[data-tile-host-mount]") as HTMLElement).style.display = "none";
    renderHook(() => useFrameFocusesTile(frame, TEAM));
    post(frame.contentWindow, "codesense:frame-focus");
    expect(focused()).toBeNull();
  });
});
