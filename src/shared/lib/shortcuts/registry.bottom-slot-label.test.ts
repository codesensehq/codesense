// SPDX-License-Identifier: MIT
/**
 * ⌘K's "Bottom slot: change workspace…": listed in the Tiles group, unbound, in the main window,
 * and only while the slot's label is mounted (the sub-flag on, main's slot off, a context repo
 * open). Running it opens the label's picker. The seam is the real one: a mounted label registers
 * its opener there.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerSlotLabelOpener } from "@/features/viewer/lib/slot-label-picker";

import { SHORTCUT_ACTIONS } from "./registry";

const action = () => SHORTCUT_ACTIONS.find((a) => a.id === "viewer.change-bottom-workspace");

let unmount: (() => void) | null = null;
/** A label mounting: it registers its opener, as `SlotLabel` does. */
const mountLabel = (open = vi.fn()) => {
  unmount = registerSlotLabelOpener(open);
  return open;
};

afterEach(() => {
  unmount?.();
  unmount = null;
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

  it("is offered only while a label is mounted, so never with no context repo", () => {
    expect(action()?.available?.()).toBe(false);
    mountLabel();
    expect(action()?.available?.()).toBe(true);
    unmount?.();
    expect(action()?.available?.()).toBe(false);
  });

  it("opens the label's picker", () => {
    const open = mountLabel();
    action()?.run();
    expect(open).toHaveBeenCalledOnce();
  });
});
