// SPDX-License-Identifier: MIT
/**
 * ⌘P's rows beside the files: the tile + menu's built-ins, ranked with the files, and the apps'
 * + New rows, shown first only while the query names the app. A pick opens into the focused
 * group; a peek shows a built-in page in the quick view and opens the rest.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NewTabRow } from "./tile-new-tab-rows";

const calls = vi.hoisted(() => ({
  rows: vi.fn((..._: unknown[]): NewTabRow[] => []),
  newNote: vi.fn(),
  newShell: vi.fn(),
  openKey: vi.fn((..._: unknown[]) => true),
  engine: { available: true } as { available: boolean; reason?: string } | null,
}));
vi.mock("./tile-new-tab-rows", async (actual) => ({
  ...(await actual<typeof import("./tile-new-tab-rows")>()),
  builtInTileRows: calls.rows,
}));
vi.mock("./installed-app-tiles", () => ({ useInstalledAppTiles: () => [] }));
vi.mock("@/features/browser/lib/browser-engine", () => ({
  useBrowserEngine: () => calls.engine,
  newBrowserKey: () => "browser:new123",
}));
vi.mock("@/features/notes/lib/open-note", () => ({ openNewNote: calls.newNote }));
vi.mock("./tile-new-shell", () => ({ openNewShellInTile: calls.newShell }));
vi.mock("./tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("./tile-key-actions")>()),
  actingTabTileOf: () => "t1",
  openKeyInTiles: calls.openKey,
}));

import { isBuiltInItem, useQuickOpenBuiltIns } from "./quick-open-built-ins";
import { closeQuickView, quickViewTarget } from "./quick-view-store";

const settings = { label: "Settings", tileKey: "page:settings", pick: vi.fn() };
const docs = { label: "Docs", pick: vi.fn() };
const off = { label: "Machines", tileKey: "page:machines", disabled: "Not here", pick: vi.fn() };

beforeEach(() => {
  for (const row of [settings, docs, off]) row.pick.mockReset();
  for (const fn of [calls.newNote, calls.newShell, calls.openKey]) fn.mockClear();
  calls.engine = { available: true };
  calls.rows.mockReset().mockReturnValue([settings, docs, off]);
  closeQuickView();
});

const hook = () => renderHook(() => useQuickOpenBuiltIns("acme:core")).result.current;
const shownFor = (query: string) =>
  hook()
    .items.filter((i) => !i.when || i.when(query))
    .map((i) => i.label);

describe("things", () => {
  it("lists the + menu's enabled built-ins, opening into the focused group", () => {
    expect(calls.rows).not.toHaveBeenCalled();
    const { items } = hook();
    expect(calls.rows).toHaveBeenCalledWith("acme:core", null, "acme", []);
    expect(items.filter((i) => !i.when).map((i) => [i.id, i.label, i.sublabel])).toEqual([
      ["builtin:Settings", "Settings", "Built-in"],
      ["builtin:Docs", "Docs", "Built-in"],
    ]);
    expect(items.every((i) => isBuiltInItem(i.id))).toBe(true);
    expect(isBuiltInItem("/orgs/acme/core/content/settings.md")).toBe(false);
    expect(hook().pick("builtin:Settings")).toBe(true);
    expect(settings.pick).toHaveBeenCalled();
    expect(hook().pick("builtin:Nope")).toBe(false);
  });

  it("peeks at a built-in page, and opens one with no peek", () => {
    expect(hook().peek("builtin:Settings")).toBe(true);
    expect(quickViewTarget()).toEqual({ kind: "tile", key: "page:settings", label: "Settings" });
    expect(settings.pick).not.toHaveBeenCalled();
    hook().peek("builtin:Docs");
    expect(docs.pick).toHaveBeenCalled();
  });
});

describe("+ New rows", () => {
  it("show first only while the query names the app", () => {
    expect(shownFor("")).toEqual(["Settings", "Docs"]);
    expect(shownFor("ns")).toEqual(["Settings", "Docs"]);
    expect(shownFor("note")).toContain("New Note");
    expect(shownFor("new term")).toContain("New Terminal");
    expect(shownFor("brow")).toContain("New Browser tab");
    expect(hook().items.find((i) => i.label === "New Note")?.tier).toBe(-1);
  });

  it("open empty at once in the focused group, a peek too", () => {
    hook().pick("builtin:new:Note");
    expect(calls.newNote).toHaveBeenCalledWith("acme:core");
    hook().peek("builtin:new:Terminal");
    expect(calls.newShell).toHaveBeenCalledWith("acme:core", { cell: "t1" });
    hook().pick("builtin:new:Browser tab");
    expect(calls.openKey).toHaveBeenCalledWith("acme:core", "browser:new123");
    expect(quickViewTarget()).toBeNull();
  });

  it("offer no browser in a build without the engine", () => {
    calls.engine = { available: false, reason: "Not in this build" };
    expect(shownFor("browser")).not.toContain("New Browser tab");
  });
});
