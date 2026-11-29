// SPDX-License-Identifier: MIT
/**
 * The tiles' nav fold is drawn only: when the width floor needs the nav's width the team's nav
 * draws collapsed, and the stored nav state is never written. Widening ends the fold. A person's
 * own toggle or collapse ends it too, and from then on the nav is as they set it.
 */
import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  saveAppState: vi.fn().mockResolvedValue(undefined),
  loadAppState: vi.fn().mockResolvedValue("{}"),
  pushViewerState: vi.fn().mockResolvedValue(undefined),
  checkPathExists: vi.fn().mockResolvedValue(true),
}));
vi.mock("@/shared/lib/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() },
  initLogging: vi.fn().mockResolvedValue(undefined),
}));

import { toggleNavCollapsed } from "@/features/viewer/lib/focus-cascade";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { navSolverFolded, setNavSolverFold, useNavSolverFolded } from "./nav-solver-fold";

const TEAM = "acme:core";
const OTHER = "acme:ops";
const stored = () => useViewerStore.getState().navCollapsed[TEAM];

beforeEach(() => {
  setNavSolverFold(TEAM, false);
  setNavSolverFold(OTHER, false);
  useViewerStore.setState({ navCollapsed: {} });
});

describe("the solver's nav fold", () => {
  it("folds the nav drawn only, and widening ends it: the stored state is never written", () => {
    const write = vi.spyOn(useViewerStore.getState(), "setNavCollapsed");
    setNavSolverFold(TEAM, true);
    expect(navSolverFolded(TEAM)).toBe(true);
    setNavSolverFold(TEAM, false);
    expect(navSolverFolded(TEAM)).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(stored()).toBeUndefined();
  });

  it("a person's toggle while it folds opens the nav and ends the fold", () => {
    setNavSolverFold(TEAM, true);
    toggleNavCollapsed(TEAM);
    expect(navSolverFolded(TEAM)).toBe(false);
    expect(stored()).toBe(false);
  });

  it("a person's own collapse ends the fold and stays theirs after widening", () => {
    setNavSolverFold(TEAM, true);
    useViewerStore.getState().setNavCollapsed(TEAM, true);
    expect(navSolverFolded(TEAM)).toBe(false);
    setNavSolverFold(TEAM, false);
    expect(stored()).toBe(true);
  });

  it("without a fold, a toggle flips the stored state as before", () => {
    toggleNavCollapsed(TEAM);
    expect(stored()).toBe(true);
    toggleNavCollapsed(TEAM);
    expect(stored()).toBe(false);
  });

  it("each team's fold is its own, and outlives a reader that unmounts", () => {
    const reader = renderHook(({ team }) => useNavSolverFolded(team), {
      initialProps: { team: TEAM as string | null },
      wrapper: StrictMode,
    });
    expect(reader.result.current).toBe(false);
    act(() => setNavSolverFold(TEAM, true));
    expect(reader.result.current).toBe(true);
    expect(navSolverFolded(OTHER)).toBe(false);
    reader.rerender({ team: OTHER });
    expect(reader.result.current).toBe(false);
    reader.unmount();
    expect(navSolverFolded(TEAM)).toBe(true);
    expect(renderHook(() => useNavSolverFolded(null)).result.current).toBe(false);
  });
});
