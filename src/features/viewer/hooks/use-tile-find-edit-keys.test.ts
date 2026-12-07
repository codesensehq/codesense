// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { findShortcutAction } from "@/shared/lib/shortcuts/registry";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { useTileFindEditKeys } from "./use-tile-find-edit-keys";

const TEAM = "acme:core";

const tile = vi.hoisted(() => ({
  focused: true,
  find: vi.fn(),
  mode: vi.fn(),
}));
vi.mock("../lib/tile-file-focus", () => ({
  openFindInFocusedFileTile: (teamKey: string) => (tile.find(teamKey), tile.focused),
  focusedFileTileKey: () => (tile.focused ? "doc:acme:core/a.md" : null),
  toggleModeOfFocusedFileTile: (teamKey: string) => (tile.mode(teamKey), tile.focused),
}));
const scope = vi.hoisted(() => ({ active: true }));
vi.mock("@/shared/lib/warm-scopes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/warm-scopes")>()),
  isScopeActive: () => scope.active,
}));
vi.mock("@/shared/hooks/use-active-workspace-context", () => ({
  getActiveWorkspaceContext: () => ({ teamKey: TEAM }),
}));

const viewer = { find: vi.fn(), edit: vi.fn() };
const pressFind = () =>
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "f", metaKey: true }));
  });
const pressViewToggle = (target: Element = document.body) => {
  const e = new KeyboardEvent("keydown", {
    code: "KeyV",
    key: "v",
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
  });
  act(() => void target.dispatchEvent(e));
  return e;
};
/** ⌘E and File ▸ Edit File: both run the registry's `viewer.edit-file`. */
const runEditFile = () => act(() => findShortcutAction("viewer.edit-file")!.run());

beforeEach(() => {
  tile.focused = true;
  scope.active = true;
  vi.clearAllMocks();
  useViewerStore.setState({ editFileRequest: null });
});

describe("useTileFindEditKeys", () => {
  it("⌘F finds in a focused file tile, not the viewer", () => {
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    pressFind();
    expect(tile.find).toHaveBeenCalledWith(TEAM);
    expect(viewer.find).not.toHaveBeenCalled();
  });

  it("⌘F finds in the viewer when no file tile is focused", () => {
    tile.focused = false;
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    pressFind();
    expect(viewer.find).toHaveBeenCalledTimes(1);
  });

  it("⌘F still finds in a focused file tile with no viewer", () => {
    renderHook(() => useTileFindEditKeys(TEAM));
    pressFind();
    expect(tile.find).toHaveBeenCalledWith(TEAM);
  });

  it("⌘F does nothing for a team that is not on screen", () => {
    scope.active = false;
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    pressFind();
    expect(tile.find).not.toHaveBeenCalled();
    expect(viewer.find).not.toHaveBeenCalled();
  });

  it("⇧⌘V switches a focused file tile's mode, and stops the paste", () => {
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    const e = pressViewToggle();
    expect(tile.mode).toHaveBeenCalledWith(TEAM);
    expect(e.defaultPrevented).toBe(true);
  });

  it("⇧⌘V leaves a paste into a text field alone, and does nothing for an inactive team", () => {
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    const input = document.body.appendChild(document.createElement("input"));
    const e = pressViewToggle(input);
    expect(tile.mode).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    input.remove();
    scope.active = false;
    pressViewToggle();
    expect(tile.mode).not.toHaveBeenCalled();
  });

  it("⇧⌘V is not taken when no file tile is focused", () => {
    tile.focused = false;
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    expect(pressViewToggle().defaultPrevented).toBe(false);
  });

  it("⌘E and File ▸ Edit File are taken by a focused file tile and edit nothing, not even the viewer", () => {
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    runEditFile();
    runEditFile();
    expect(viewer.edit).not.toHaveBeenCalled();
    expect(tile.mode).not.toHaveBeenCalled();
  });

  it("edits in the viewer when no file tile is focused", () => {
    tile.focused = false;
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    runEditFile();
    expect(viewer.edit).toHaveBeenCalledTimes(1);
  });

  it("leaves a request from before the mount, or for another team, alone", () => {
    act(() => useViewerStore.getState().requestEditActiveFile(TEAM));
    renderHook(() => useTileFindEditKeys(TEAM, viewer));
    act(() => useViewerStore.getState().requestEditActiveFile("acme:other"));
    expect(viewer.edit).not.toHaveBeenCalled();
  });
});
