// SPDX-License-Identifier: MIT
/**
 * ⌘K's "Bottom slot: change workspace…" and "Right slot: change workspace…": each listed in the
 * Tiles group, unbound, in the main window, and only while its own slot's label is mounted (a
 * context repo open). Running one opens its label's picker, never the other's. The seam is the
 * real one: a mounted label registers its opener there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  registerSlotLabelOpener,
  type LabelledSlot,
} from "@/features/viewer/lib/slot-label-picker";

import { useViewerStore } from "@/shared/stores/viewer-store";

import { SHORTCUT_ACTIONS } from "./registry";

let unmounts: Array<() => void> = [];
/** `slot`'s label mounting: it registers its opener, as `SlotLabel` does. */
const mountLabel = (slot: LabelledSlot, open = vi.fn()) => {
  unmounts.push(registerSlotLabelOpener(slot, open));
  return open;
};

// The right area shows, so its picker opens at once (hidden, it shows first; see right-area).
beforeEach(() => useViewerStore.setState({ rightPaneOpen: true }));

afterEach(() => {
  for (const unmount of unmounts) unmount();
  unmounts = [];
});

describe.each([
  ["bottom", "right", "Bottom slot: change workspace…"],
  ["right", "bottom", "Right slot: change workspace…"],
] as const)("viewer.change-%s-workspace", (slot, other, label) => {
  const action = () => SHORTCUT_ACTIONS.find((a) => a.id === `viewer.change-${slot}-workspace`);

  it("is an unbound Tiles command of the main window", () => {
    expect(action()).toMatchObject({
      label,
      defaultKeystroke: "",
      palette: "Tiles",
      windowScope: "main",
    });
  });

  it("is offered only while its own label is mounted, so never with no context repo", () => {
    expect(action()?.available?.()).toBe(false);
    mountLabel(other);
    expect(action()?.available?.()).toBe(false);
    mountLabel(slot);
    expect(action()?.available?.()).toBe(true);
    unmounts.pop()?.();
    expect(action()?.available?.()).toBe(false);
  });

  it("opens its label's picker, not the other's", () => {
    const theirs = mountLabel(other);
    const open = mountLabel(slot);
    action()?.run();
    expect(open).toHaveBeenCalledOnce();
    expect(theirs).not.toHaveBeenCalled();
  });
});
