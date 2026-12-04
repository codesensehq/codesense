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
  edit: vi.fn(),
}));
vi.mock("../lib/tile-file-focus", () => ({
  openFindInFocusedFileTile: (teamKey: string) => (tile.find(teamKey), tile.focused),
  editFocusedFileTile: (teamKey: string) => (tile.edit(teamKey), tile.focused),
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

  it("⌘E and File ▸ Edit File edit a focused file tile, once per request, not the viewer", () => {
    renderHook(() => useTileFindEditKeys(TEAM));
    runEditFile();
    expect(tile.edit).toHaveBeenCalledTimes(1);
    expect(tile.edit).toHaveBeenCalledWith(TEAM);
    expect(viewer.edit).not.toHaveBeenCalled();
    runEditFile();
    expect(tile.edit).toHaveBeenCalledTimes(2);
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
    expect(tile.edit).not.toHaveBeenCalled();
    expect(viewer.edit).not.toHaveBeenCalled();
  });
});
