// SPDX-License-Identifier: MIT
/**
 * The area focus is in, followed from real focus moves through the stops: focus in a bound area's
 * stop makes the tile keys act on its tree (`focusedScopeId`); a popup over the window keeps the
 * area it opened from; focus in main, on the page (a tile closed under it), or an area hidden or
 * gone gives the keys back to the foreground.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/stores/layout-store-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/stores/layout-store-client")>()),
  saveLayout: vi.fn(),
  readLayout: vi.fn(async () => null),
}));

import { focusedScopeId } from "@/features/viewer/lib/tile-scope";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { registerLandmark, type LandmarkStop } from "@/shared/tiling/landmarks";

import {
  areaLandmark,
  focusedSlotArea,
  leaveAreaFocus,
  registerSlotArea,
  sendWorkspaceToArea,
  useSlotAreas,
} from "./slot-areas";

const TEAM = "acme:default";
const ws = { id: "w2", kind: "generic" as const, cwd: "/w2", status: "ready" as const };
const KEY = workspaceKey(TEAM, ws);

let cleanups: Array<() => void> = [];
/** A stop in the page holding one button, which it returns. */
function stop(name: LandmarkStop): HTMLButtonElement {
  const el = document.body.appendChild(document.createElement("div"));
  const button = el.appendChild(document.createElement("button"));
  cleanups.push(registerLandmark(name, el));
  return button;
}
/** A popup over the window (the palette), outside every stop, holding one input. */
function popup(): HTMLInputElement {
  const el = document.body.appendChild(document.createElement("div"));
  el.setAttribute("role", "dialog");
  return el.appendChild(document.createElement("input"));
}
/** Lets a move that left focus on the page land. */
const settle = () => vi.runAllTimers();

let main: HTMLButtonElement;
let side: HTMLButtonElement;
beforeEach(() => {
  vi.useFakeTimers();
  useViewerStore.setState({
    workspaces: { [TEAM]: [{ ...ws, id: "w1", cwd: "/w1" }, ws] },
    activeWorkspace: { [TEAM]: "w1" },
    activeTeamKey: TEAM,
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
  cleanups.push(registerSlotArea({ id: "main", primary: true }));
  cleanups.push(registerSlotArea({ id: "side", primary: false }));
  main = stop(areaLandmark("main", true));
  side = stop(areaLandmark("side", false));
  expect(sendWorkspaceToArea(KEY, "side")).toBe(true);
});
afterEach(() => {
  for (const cleanup of cleanups.reverse()) cleanup();
  cleanups = [];
  document.body.replaceChildren();
  useSlotAreas.setState({ areas: [], bindings: {}, focused: null });
  vi.useRealTimers();
});

describe("the area focus is in", () => {
  it("focus in a bound area's stop: the tile keys act on its tree", () => {
    side.focus();
    settle();
    expect(focusedSlotArea()).toBe("side");
    expect(focusedScopeId()).toBe(KEY);
  });

  it("focus back in main: the keys act on the foreground", () => {
    side.focus();
    main.focus();
    settle();
    expect(focusedSlotArea()).toBeNull();
    expect(focusedScopeId()).not.toBe(KEY);
  });

  it("a popup over the window keeps the area it opened from", () => {
    side.focus();
    popup().focus();
    settle();
    expect(focusedSlotArea()).toBe("side");
    expect(focusedScopeId()).toBe(KEY);
  });

  it("focus left on the page (its tile closed under it) holds no area", () => {
    side.focus();
    settle();
    side.remove();
    side.blur();
    settle();
    expect(focusedSlotArea()).toBeNull();
    expect(focusedScopeId()).not.toBe(KEY);
  });

  it("reading the area writes nothing; the store lets the gone one go after the read", async () => {
    side.focus();
    settle();
    side.remove();
    expect(focusedSlotArea()).toBeNull();
    expect(useSlotAreas.getState().focused).toBe("side");
    await Promise.resolve();
    expect(useSlotAreas.getState().focused).toBeNull();
  });

  it("an area hidden or gone holds no focus, whichever path hid it", () => {
    side.focus();
    settle();
    leaveAreaFocus("main");
    expect(focusedSlotArea()).toBe("side");
    leaveAreaFocus("side");
    expect(focusedSlotArea()).toBeNull();
    side.focus();
    main.focus();
    side.focus();
    settle();
    expect(focusedSlotArea()).toBe("side");
    // Its unregister (the place unmounting) lets go of it too.
    cleanups.splice(1, 1)[0]!();
    expect(focusedSlotArea()).toBeNull();
  });
});
