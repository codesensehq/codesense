// SPDX-License-Identifier: MIT
/**
 * ⌘[ and ⌘] on macOS with keyboard focus in a tile, its group's frame or a tab's body, step that
 * group's tabs as ⇧⌘[ and ⇧⌘] do; anywhere else they are Back and Forward. Off macOS (⌥← and ⌥→)
 * they stay Back and Forward everywhere.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { restorePlatform, setPlatform } from "@/test/platform";

const tile = vi.hoisted(() => ({ stepFocusedTab: vi.fn(() => true) }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  stepFocusedTab: tile.stepFocusedTab,
}));
const nav = vi.hoisted(() => ({ contextBack: vi.fn(), contextForward: vi.fn() }));
vi.mock("@/features/viewer/lib/context-switch", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/context-switch")>()),
  contextBack: nav.contextBack,
  contextForward: nav.contextForward,
}));

import { SHORTCUT_ACTIONS } from "./registry";

const run = (id: string) => SHORTCUT_ACTIONS.find((a) => a.id === id)!.run();

/** Puts keyboard focus in an input inside a new element carrying `attr`. */
function focusInto(attr: string) {
  const host = document.createElement("div");
  host.setAttribute(attr, "doc:acme:default/a.md");
  const input = host.appendChild(document.createElement("input"));
  document.body.append(host);
  input.focus();
}

beforeEach(() => {
  setPlatform("MacIntel");
  vi.clearAllMocks();
});
afterEach(() => {
  restorePlatform();
  document.body.replaceChildren();
});

describe("⌘[ and ⌘]", () => {
  it.each(["data-tile-body", "data-tile-frame"])(
    "step the tabs of the tile group whose %s holds the keyboard, and never run Back",
    (attr) => {
      focusInto(attr);
      run("nav.context-back");
      run("nav.context-forward");
      expect(tile.stepFocusedTab.mock.calls).toEqual([["prev"], ["next"]]);
      expect(nav.contextBack).not.toHaveBeenCalled();
      expect(nav.contextForward).not.toHaveBeenCalled();
    },
  );

  it("are Back and Forward with the keyboard outside every tile", () => {
    focusInto("data-sidebar");
    run("nav.context-back");
    run("nav.context-forward");
    expect(nav.contextBack).toHaveBeenCalledOnce();
    expect(nav.contextForward).toHaveBeenCalledOnce();
    expect(tile.stepFocusedTab).not.toHaveBeenCalled();
  });

  it("stay Back and Forward in a tile off macOS", () => {
    setPlatform("Win32");
    focusInto("data-tile-body");
    run("nav.context-back");
    expect(nav.contextBack).toHaveBeenCalledOnce();
    expect(tile.stepFocusedTab).not.toHaveBeenCalled();
  });
});
