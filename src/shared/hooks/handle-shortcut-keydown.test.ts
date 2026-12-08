// SPDX-License-Identifier: MIT
/**
 * A key whose action can't act where focus is (`unavailableReason`) says why instead of doing
 * nothing: its default is prevented, the sentence shows as a toast and the action doesn't run.
 * The right slot holding focus is the case: Arrange and Even sizes don't reach it yet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast }));

const tabTile = vi.hoisted(() => ({ focused: null as string | null }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  focusedTabTileOf: () => tabTile.focused,
}));

import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { ARRANGE_NOT_IN_RIGHT } from "@/shared/lib/shortcuts/registry";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { restorePlatform, setPlatform } from "@/test/platform";

import { handleShortcutKeydown } from "./handle-shortcut-keydown";

const gate = () => ({
  settingsPanelOpen: false,
  hasActiveWorkspace: true,
  hasTeam: true,
  rowPopupFocused: false,
});

/** ⌘⇧L, the Arrange key. */
const arrangeKey = () =>
  new KeyboardEvent("keydown", {
    key: "L",
    code: "KeyL",
    metaKey: true,
    shiftKey: true,
    cancelable: true,
  });

function rightSlotOn() {
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
}

beforeEach(() => {
  setPlatform("MacIntel");
  toast.mockClear();
});

afterEach(() => {
  restorePlatform();
  useSlotAreas.setState({ focused: null });
  useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
  useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
});

describe("handleShortcutKeydown and an action that says why it can't act", () => {
  it("with the right slot focused, ⌘⇧L shows the reason and doesn't run", () => {
    rightSlotOn();
    useSlotAreas.setState({ focused: RIGHT_AREA });
    const run = vi.fn();
    const e = arrangeKey();
    handleShortcutKeydown(e, { shortcuts: {}, gate, run });
    expect(e.defaultPrevented).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(ARRANGE_NOT_IN_RIGHT, expect.anything());
  });

  it.each([
    ["in a row popup", { rowPopupFocused: true }],
    ["with no team", { hasTeam: false }],
  ])("%s, where no key like it acts, ⌘⇧L passes through: no reason, no run", (_name, patch) => {
    rightSlotOn();
    useSlotAreas.setState({ focused: RIGHT_AREA });
    const run = vi.fn();
    const e = arrangeKey();
    handleShortcutKeydown(e, { shortcuts: {}, gate: () => ({ ...gate(), ...patch }), run });
    expect(e.defaultPrevented).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });

  it("with another area focused, ⌘⇧L runs as before", () => {
    rightSlotOn();
    useSlotAreas.setState({ focused: "bottom" });
    const run = vi.fn();
    handleShortcutKeydown(arrangeKey(), { shortcuts: {}, gate, run });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ id: "viewer.cycle-foreground-layout" }),
    );
    expect(toast).not.toHaveBeenCalled();
  });

  it("with the right slot off, a stale focused area changes nothing", () => {
    useSlotAreas.setState({ focused: RIGHT_AREA });
    const run = vi.fn();
    handleShortcutKeydown(arrangeKey(), { shortcuts: {}, gate, run });
    expect(run).toHaveBeenCalled();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe("handleShortcutKeydown and ⇧⌘] outside a terminal", () => {
  const nextTabKey = () =>
    new KeyboardEvent("keydown", {
      key: "}",
      code: "BracketRight",
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    });

  afterEach(() => {
    tabTile.focused = null;
  });

  it("is left to the viewer with no tile focused", () => {
    const run = vi.fn();
    handleShortcutKeydown(nextTabKey(), { shortcuts: {}, gate, run });
    expect(run).not.toHaveBeenCalled();
  });

  it("steps a focused tile's tabs through the registry", () => {
    tabTile.focused = "tile";
    const run = vi.fn();
    handleShortcutKeydown(nextTabKey(), { shortcuts: {}, gate, run });
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ id: "viewer.cycle-terminal-tab-next" }),
    );
  });
});
