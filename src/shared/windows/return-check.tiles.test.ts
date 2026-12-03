// SPDX-License-Identifier: MIT
/**
 * A shell window's answer to the return check (`return-check.ts`): the coalesced `group_commit`
 * is flushed first, then `windowDirty` decides. A dirty file tile keeps the window; a clean one
 * answers clean and, from then until the cancel, refuses a new edit.
 */
import "@/test/prefs-state-fixture";
import { toast } from "sonner";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
  windowGetSlice: vi.fn().mockRejectedValue(new Error("no registry")),
  windowReturnCheckAck: vi.fn().mockResolvedValue(true),
}));

const order = vi.hoisted(() => [] as string[]);
vi.mock("@/features/dashboard/lib/frame-lifecycle", async (importActual) => ({
  ...(await importActual<object>()),
  flushAll: vi.fn(async (ms: number) => {
    order.push(`flushAll ${ms}`);
  }),
}));
vi.mock("@/shared/stores/layout-store-client", async (importActual) => ({
  ...(await importActual<object>()),
  flushGroupCommits: vi.fn(async () => {
    order.push("flushGroupCommits");
  }),
}));
vi.mock("@/shared/lib/current-window", () => ({ isMainWindow: () => false }));

import { resetTileDirtyForTests, setTileFileDirty } from "@/features/viewer/lib/tile-dirty-guard";
import {
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
} from "@/features/viewer/lib/tile-file-edit";
import { windowReturnCheckAck } from "@/tauri/commands";

import type { ItemKey } from "./item-key";
import { isWindowClosing, onReturnCheck, onReturnCheckCancel } from "./return-check";
import { installSliceSource } from "./slice";

const FILE = "doc:acme:docs/a.md";
const TILE: ItemKey = { kind: "tile", team: "acme:docs", id: FILE };
const ack = vi.mocked(windowReturnCheckAck);
const notice = vi.spyOn(toast, "info").mockImplementation(() => "");

function holding(shell: boolean): void {
  const slice = { label: "pane-1", layoutRef: null, items: [TILE], number: 2, shell };
  installSliceSource({ current: () => slice, subscribe: () => () => {} });
}

beforeEach(() => {
  order.length = 0;
  ack.mockClear().mockImplementation(async (dirty: boolean) => {
    order.push(`ack ${dirty}`);
    return true;
  });
  notice.mockClear();
  onReturnCheckCancel();
  resetTileDirtyForTests();
  resetTileFileEditForTests();
});

describe.each(["close", "main_close", "profile_switch", "repo_removed"])("reason %s", (reason) => {
  it("a dirty file tile keeps the window", async () => {
    holding(true);
    setTileFileDirty(FILE, true);
    await onReturnCheck({ reason, budgetMs: 500 });
    expect(ack).toHaveBeenCalledWith(true);
    expect(notice).toHaveBeenCalled();
    expect(isWindowClosing()).toBe(false);
  });

  it("a clean window flushes the group commit first, then answers clean and refuses edits", async () => {
    holding(true);
    await onReturnCheck({ reason, budgetMs: 500 });
    expect(order).toEqual(["flushGroupCommits", "flushAll 500", "ack false"]);
    expect(isWindowClosing()).toBe(true);
    setTileFileEditing(FILE, true);
    expect(isTileFileEditing(FILE)).toBe(false);
    onReturnCheckCancel();
    setTileFileEditing(FILE, true);
    expect(isTileFileEditing(FILE)).toBe(true);
  });
});

it("a satellite that is not a shell ignores a dirty file tile and answers clean", async () => {
  holding(false);
  setTileFileDirty(FILE, true);
  await onReturnCheck({ reason: "close", budgetMs: 500 });
  expect(order).not.toContain("flushGroupCommits");
  expect(ack).toHaveBeenCalledWith(false);
});
