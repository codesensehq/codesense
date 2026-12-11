// SPDX-License-Identifier: MIT
/**
 * ⌘P's built-ins are the tile + menu's rows, as items ranked with the files: a pick runs the
 * row's open, with ⌥ its new-group open, and an id that is no built-in picks nothing.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { NewTabRow } from "./tile-new-tab-rows";

const calls = vi.hoisted(() => ({
  rows: vi.fn((..._: unknown[]): NewTabRow[] => []),
}));
vi.mock("./tile-new-tab-rows", () => ({ builtInTileRows: calls.rows }));
vi.mock("./installed-app-tiles", () => ({ useInstalledAppTiles: () => [] }));

import { isBuiltInItem, useQuickOpenBuiltIns } from "./quick-open-built-ins";
import { closeQuickView, quickViewTarget } from "./quick-view-store";

const settings = { label: "Settings", tileKey: "page:settings", pick: vi.fn(), pickNew: vi.fn() };
const docs = { label: "Docs", pick: vi.fn() };
const app = { label: "Board", id: "app:acme/board", pick: vi.fn() };

beforeEach(() => {
  for (const row of [settings, docs, app]) row.pick.mockReset();
  settings.pickNew.mockReset();
  calls.rows.mockReset().mockReturnValue([settings, docs, app]);
  closeQuickView();
});

it("lists the + menu's built-ins, opening into the focused tile", () => {
  const { result } = renderHook(() => useQuickOpenBuiltIns("acme:core"));
  expect(calls.rows).toHaveBeenCalledWith("acme:core", null, "acme", []);
  expect(result.current.items.map((i) => [i.id, i.label, i.sublabel])).toEqual([
    ["builtin:Settings", "Settings", "Built-in"],
    ["builtin:Docs", "Docs", "Built-in"],
    ["builtin:app:acme/board", "Board", "Built-in"],
  ]);
  expect(result.current.items.every((i) => isBuiltInItem(i.id))).toBe(true);
  expect(isBuiltInItem("/orgs/acme/core/content/settings.md")).toBe(false);
});

it("opens a pick in the focused tile, or with ⌥ as a new group", () => {
  const { result } = renderHook(() => useQuickOpenBuiltIns("acme:core"));
  expect(result.current.pick("builtin:Settings", { alt: false })).toBe(true);
  expect(settings.pick).toHaveBeenCalled();
  expect(result.current.pick("builtin:Settings", { alt: true })).toBe(true);
  expect(settings.pickNew).toHaveBeenCalled();
});

it("opens a row with no new-group open as a tab, even with ⌥", () => {
  const { result } = renderHook(() => useQuickOpenBuiltIns("acme:core"));
  result.current.pick("builtin:Docs", { alt: true });
  expect(docs.pick).toHaveBeenCalled();
});

it("picks nothing for an id that is no built-in", () => {
  const { result } = renderHook(() => useQuickOpenBuiltIns("acme:core"));
  expect(result.current.pick("builtin:Nope", { alt: false })).toBe(false);
});

it("peeks at a built-in page in the quick view, and opens one with no peek", () => {
  const { result } = renderHook(() => useQuickOpenBuiltIns("acme:core"));
  expect(result.current.peek("builtin:Settings")).toBe(true);
  expect(quickViewTarget()).toEqual({ kind: "tile", key: "page:settings", label: "Settings" });
  expect(settings.pick).not.toHaveBeenCalled();
  result.current.peek("builtin:Docs");
  expect(docs.pick).toHaveBeenCalled();
});
