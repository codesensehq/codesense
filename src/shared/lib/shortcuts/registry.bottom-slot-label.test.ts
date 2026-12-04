// SPDX-License-Identifier: MIT
/**
 * ⌘K's "Bottom slot: change workspace…": listed in the Tiles group, unbound, in the main window,
 * and only while the slot's label is mounted (the sub-flag on, main's slot off, a context repo
 * open). Running it opens the label's picker.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => ({ mounted: false, opened: 0 }));
vi.mock("@/features/viewer/lib/slot-label-picker", () => ({
  slotLabelMounted: () => picker.mounted,
  openSlotLabelPicker: () => {
    if (!picker.mounted) return false;
    picker.opened += 1;
    return true;
  },
}));

import { SHORTCUT_ACTIONS } from "./registry";

const action = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.change-bottom-workspace");

beforeEach(() => {
  picker.mounted = false;
  picker.opened = 0;
});

describe("viewer.change-bottom-workspace", () => {
  it("is an unbound Tiles command of the main window", () => {
    expect(action()).toMatchObject({
      label: "Bottom slot: change workspace…",
      defaultKeystroke: "",
      palette: "Tiles",
      windowScope: "main",
    });
  });

  it("is offered only while the label is mounted, so never with no context repo", () => {
    expect(action()?.available?.()).toBe(false);
    picker.mounted = true;
    expect(action()?.available?.()).toBe(true);
  });

  it("opens the label's picker", () => {
    picker.mounted = true;
    action()?.run();
    expect(picker.opened).toBe(1);
  });
});
