// SPDX-License-Identifier: MIT
/**
 * The nav fold: when the tiles' floor needs the nav's width, the app collapses the nav with the
 * person's own setter and remembers, in memory, that it did. Widening reopens it, unless the
 * person toggled the nav since; their toggle wins. A nav the person collapsed is never reopened.
 */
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

import { useViewerStore } from "@/shared/stores/viewer-store";
import { toggleNavCollapsed } from "@/features/viewer/lib/focus-cascade";

import { createNavFold } from "./nav-fold";

const TEAM = "acme:core";
const collapsed = () => useViewerStore.getState().navCollapsed[TEAM];

beforeEach(() => {
  useViewerStore.setState({ navCollapsed: {} });
});

describe("createNavFold", () => {
  it("collapses the nav and reopens it on widening", () => {
    const fold = createNavFold(TEAM);
    fold.fold(true);
    expect(collapsed()).toBe(true);
    expect(fold.folded()).toBe(true);
    fold.fold(false);
    expect(collapsed()).toBe(false);
    expect(fold.folded()).toBe(false);
    fold.dispose();
  });

  it("a person's toggle in between wins: widening leaves the nav as they set it", () => {
    const fold = createNavFold(TEAM);
    fold.fold(true);
    toggleNavCollapsed(TEAM);
    toggleNavCollapsed(TEAM);
    expect(collapsed()).toBe(true);
    expect(fold.folded()).toBe(false);
    fold.fold(false);
    expect(collapsed()).toBe(true);
    fold.dispose();
  });

  it("never reopens a nav the person collapsed", () => {
    useViewerStore.getState().setNavCollapsed(TEAM, true);
    const fold = createNavFold(TEAM);
    fold.fold(true);
    expect(fold.folded()).toBe(false);
    fold.fold(false);
    expect(collapsed()).toBe(true);
    fold.dispose();
  });

  it("asking twice collapses once, and a reopen with nothing folded writes nothing", () => {
    const fold = createNavFold(TEAM);
    const spy = vi.spyOn(useViewerStore.getState(), "setNavCollapsed");
    fold.fold(false);
    expect(spy).not.toHaveBeenCalled();
    fold.fold(true);
    fold.fold(true);
    expect(spy).toHaveBeenCalledTimes(1);
    fold.dispose();
  });
});
