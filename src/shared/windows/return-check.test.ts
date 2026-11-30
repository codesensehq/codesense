// SPDX-License-Identifier: MIT
/**
 * A satellite's answer to the registry's return check (`return-check.ts`): an item with an
 * unsaved edit is shown again with the shared notice and the answer is dirty; otherwise the
 * window flushes its frames within the budget and answers clean, and from then until the
 * registry cancels the round no edit starts. The notice is the one `closeTab` shows.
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

vi.mock("@/shared/lib/current-window", () => ({ isMainWindow: () => false }));

import { useViewerStore } from "@/shared/stores/viewer-store";
import { windowReturnCheckAck } from "@/tauri/commands";

import type { ItemKey } from "./item-key";
import {
  FINISH_OR_DISCARD_EDIT,
  isWindowClosing,
  onReturnCheck,
  onReturnCheckCancel,
} from "./return-check";
import { installSliceSource } from "./slice";

const TEAM = "acme:docs";
const A: ItemKey = { kind: "tab", team: TEAM, id: "a.md" };
const ack = vi.mocked(windowReturnCheckAck);
const notice = vi.spyOn(toast, "info").mockImplementation(() => "");

function holding(items: ItemKey[]): void {
  const slice = { label: "pane-1", layoutRef: null, items, number: 2 };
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
  useViewerStore.setState({ editingDirtyPaths: {}, editFileRequest: null });
  holding([A]);
});

describe("the return check", () => {
  it("a dirty item answers dirty, is shown again with the shared notice, and flushes nothing", async () => {
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: ["a.md"] } });
    await onReturnCheck({ reason: "close", budgetMs: 300 });
    expect(order).toEqual(["ack true"]);
    expect(notice).toHaveBeenCalledWith(FINISH_OR_DISCARD_EDIT);
    expect(useViewerStore.getState().activeTab[TEAM]).toBe("a.md");
    expect(isWindowClosing()).toBe(false);
  });

  it("a clean window flushes within the budget, then answers clean", async () => {
    await onReturnCheck({ reason: "profile_switch", budgetMs: 300 });
    expect(order).toEqual(["flushAll 300", "ack false"]);
    expect(notice).not.toHaveBeenCalled();
  });

  it("after a clean answer no edit starts until the registry cancels the round", async () => {
    await onReturnCheck({ reason: "close", budgetMs: 300 });
    expect(isWindowClosing()).toBe(true);
    useViewerStore.getState().requestEditActiveFile(TEAM);
    expect(useViewerStore.getState().editFileRequest).toBeNull();

    onReturnCheckCancel();
    expect(isWindowClosing()).toBe(false);
    useViewerStore.getState().requestEditActiveFile(TEAM);
    expect(useViewerStore.getState().editFileRequest?.teamKey).toBe(TEAM);
  });

  it("an edit that turns dirty while closing is still recorded, so the next check answers dirty", async () => {
    await onReturnCheck({ reason: "close", budgetMs: 300 });
    useViewerStore.getState().setEditingDirtyPaths(TEAM, ["a.md"]);
    expect(useViewerStore.getState().editingDirtyPaths[TEAM]).toEqual(["a.md"]);
    onReturnCheckCancel();
    order.length = 0;
    await onReturnCheck({ reason: "close", budgetMs: 300 });
    expect(order).toEqual(["ack true"]);
  });

  it("an edit can still finish while the window is closing", async () => {
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: ["b.md"] } });
    holding([A]);
    await onReturnCheck({ reason: "close", budgetMs: 300 });
    useViewerStore.getState().setEditingDirtyPaths(TEAM, []);
    expect(useViewerStore.getState().editingDirtyPaths[TEAM]).toEqual([]);
  });

  it("closeTab refuses a dirty tab with the same notice", () => {
    useViewerStore.setState({ editingDirtyPaths: { [TEAM]: ["a.md"] } });
    useViewerStore.getState().closeTab(TEAM, "", "a.md");
    expect(notice).toHaveBeenCalledWith(FINISH_OR_DISCARD_EDIT);
  });
});
