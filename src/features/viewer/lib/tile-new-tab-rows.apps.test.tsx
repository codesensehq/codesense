// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InstalledAppTile } from "@/tauri/commands";
import { CONTEXT_INDEX_CHANGED_EVENT } from "@/tauri/events";

import { resetInstalledAppTilesForTests } from "./installed-app-tiles";
import { useTileNewTabRows } from "./tile-new-tab-rows";

const { opened, installed, listAppTiles, handlers } = vi.hoisted(() => {
  const installed: { tiles: InstalledAppTile[] } = { tiles: [] };
  return {
    opened: vi.fn(),
    installed,
    listAppTiles: vi.fn(async () => installed.tiles),
    handlers: new Map<string, (e: { payload: unknown }) => void>(),
  };
});
vi.mock("./tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./tile-key-actions")>()),
  openKeyInTiles: opened,
}));
vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  listAppTiles,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: (event: string, _scope: string, handler: (e: { payload: unknown }) => void) => {
    handlers.set(event, handler);
    return Promise.resolve(() => handlers.delete(event));
  },
}));

const TEAM = "acme:default";
const ICON = "data:image/svg+xml;base64,PHN2Zy8+";
/** A fixture app installed in the Private content, with two tiles and an icon. */
const BOARD: InstalledAppTile[] = [
  { key: "app:private:acme/notes-board/main", title: "Board Main", icon: ICON },
  { key: "app:private:acme/notes-board/side", title: "Board", icon: ICON },
];
const labels = (rows: { label: string }[]) => rows.map((r) => r.label);

describe("the + menus' installed apps", () => {
  beforeEach(() => {
    opened.mockClear();
    listAppTiles.mockClear();
    installed.tiles = [];
    resetInstalledAppTilesForTests();
  });
  afterEach(() => resetInstalledAppTilesForTests());

  it("lists each installed app tile after the built-ins, with its title and icon, and opens it", async () => {
    installed.tiles = BOARD;
    const { result } = renderHook(() => useTileNewTabRows(TEAM, "c1"));
    expect(listAppTiles).toHaveBeenCalledWith("acme", "default");
    await waitFor(() => expect(labels(result.current)).toContain("Board Main"));
    const names = labels(result.current);
    expect(names.slice(names.indexOf("Docs"))).toEqual(["Docs", "Board Main", "Board"]);
    const row = result.current.find((r) => r.label === "Board Main")!;
    expect(row.icon).toBe(ICON);
    expect(row.id).toBe("app:private:acme/notes-board/main");
    act(() => (row.pick as () => void)());
    expect(opened).toHaveBeenCalledWith(TEAM, "app:private:acme/notes-board/main");
  });

  it("follows an install and a removal while the menu is open", async () => {
    const { result } = renderHook(() => useTileNewTabRows(TEAM, "c1"));
    await waitFor(() => expect(handlers.has(CONTEXT_INDEX_CHANGED_EVENT)).toBe(true));
    expect(labels(result.current)).not.toContain("Board Main");

    installed.tiles = BOARD;
    const change = (paths: string[]) =>
      act(() =>
        handlers.get(CONTEXT_INDEX_CHANGED_EVENT)!({
          payload: { generation: 1, paths, orgs: ["acme"], allOrgs: false, truncated: false },
        }),
      );
    // A change outside any app package reads nothing.
    const reads = listAppTiles.mock.calls.length;
    change(["notes/today.md"]);
    expect(listAppTiles.mock.calls.length).toBe(reads);

    change(["content/apps/notes-board/app.yaml"]);
    await waitFor(() => expect(labels(result.current)).toContain("Board Main"));

    installed.tiles = [];
    change(["content/apps/notes-board/app.yaml"]);
    await waitFor(() => expect(labels(result.current)).not.toContain("Board Main"));
  });
});
