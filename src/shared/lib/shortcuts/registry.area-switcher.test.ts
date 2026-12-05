// SPDX-License-Identifier: MIT
/**
 * ⌘K's "Bottom pane: change workspace…" and "Right pane: change workspace…": each listed in the
 * Tiles group, unbound, in the main window, and only while its area is registered as an area of
 * its own with a context repo open. Running one opens its area's ▾, never the other's; with its ▾
 * not drawn (the area hidden) it shows the area first. The seams are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/tauri/commands")>()),
  saveAppState: vi.fn().mockResolvedValue(undefined),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
}));

import { registerAreaSwitcherOpener } from "@/features/viewer/lib/area-switcher-opener";
import { registerSlotArea, useSlotAreas } from "@/features/shell/slots/slot-areas";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { SHORTCUT_ACTIONS } from "./registry";

let unmounts: Array<() => void> = [];
/** `area`'s ▾ mounting: it registers its opener, as `WorkspaceSwitcher` does. */
const mountSwitcher = (area: string, open = vi.fn()) => {
  unmounts.push(registerAreaSwitcherOpener(area, open));
  return open;
};
const registerArea = (id: string, primary = false) =>
  unmounts.push(registerSlotArea({ id, primary }));

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => (run(0), 0));
  useViewerStore.setState({ rightPaneOpen: true });
  useOrgStore.setState({ activeOrgSlug: "acme", activeTeamName: "alpha" } as never);
});

afterEach(() => {
  for (const unmount of unmounts.reverse()) unmount();
  unmounts = [];
  useSlotAreas.setState({ areas: [], bindings: {}, focused: null });
  vi.unstubAllGlobals();
});

describe.each([
  ["bottom", "right", "Bottom pane: change workspace…"],
  ["right", "bottom", "Right pane: change workspace…"],
] as const)("viewer.change-%s-workspace", (area, other, label) => {
  const action = () => SHORTCUT_ACTIONS.find((a) => a.id === `viewer.change-${area}-workspace`);

  it("is an unbound Tiles command of the main window", () => {
    expect(action()).toMatchObject({
      label,
      defaultKeystroke: "",
      palette: "Tiles",
      windowScope: "main",
    });
  });

  it("is offered only while its own area is registered, and not as the primary area", () => {
    expect(action()?.available?.()).toBe(false);
    registerArea(other);
    expect(action()?.available?.()).toBe(false);
    registerArea(area, true);
    expect(action()?.available?.()).toBe(false);
    unmounts.pop()?.();
    registerArea(area);
    expect(action()?.available?.()).toBe(true);
  });

  it("opens its area's ▾, not the other's", () => {
    const theirs = mountSwitcher(other);
    const open = mountSwitcher(area);
    action()?.run();
    expect(open).toHaveBeenCalledOnce();
    expect(theirs).not.toHaveBeenCalled();
  });
});

it("shows a hidden right first, then opens its ▾", () => {
  useViewerStore.setState({ rightPaneOpen: false });
  const open = vi.fn();
  const unsubscribe = useViewerStore.subscribe((s) => {
    if (s.rightPaneOpen && unmounts.length === 0) mountSwitcher("right", open);
  });
  SHORTCUT_ACTIONS.find((a) => a.id === "viewer.change-right-workspace")?.run();
  unsubscribe();
  expect(useViewerStore.getState().rightPaneOpen).toBe(true);
  expect(open).toHaveBeenCalledOnce();
});
