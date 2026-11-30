// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import {
  resetTilePrivateOverridesForTests,
  setTilePrivateOverride,
  showTilePrivateVersion,
  tilePrivateOverrideOf,
  usePrivateShownTiles,
  useTilePrivateOverride,
} from "./tile-private-override";

const NOTES = "doc:acme:core/notes.md";
const PLAN = "doc:acme:core/plan.md";
const MINE = {
  path: "/h/users/42/scratch/orgs/acme/core/content/notes.md",
  contentRoot: "/h/users/42/scratch/orgs/acme/core/content",
  shown: true,
};

beforeEach(() => resetTilePrivateOverridesForTests());

describe("a file tile's private override", () => {
  it("is none until noted, per tile", () => {
    expect(tilePrivateOverrideOf(NOTES)).toBeNull();
    setTilePrivateOverride(NOTES, MINE);
    expect(tilePrivateOverrideOf(NOTES)).toEqual(MINE);
    expect(tilePrivateOverrideOf(PLAN)).toBeNull();
  });

  it("switches between the private file and the team's, keeping the private file", () => {
    const read = renderHook(() => useTilePrivateOverride(NOTES));
    const shown = renderHook(() => usePrivateShownTiles());
    act(() => setTilePrivateOverride(NOTES, MINE));
    expect(shown.result.current.has(NOTES)).toBe(true);
    act(() => showTilePrivateVersion(NOTES, false));
    expect(read.result.current).toEqual({ ...MINE, shown: false });
    expect(shown.result.current.has(NOTES)).toBe(false);
    act(() => showTilePrivateVersion(NOTES, true));
    expect(read.result.current?.shown).toBe(true);
  });

  it("does nothing to show for a tile with none", () => {
    showTilePrivateVersion(PLAN, true);
    expect(tilePrivateOverrideOf(PLAN)).toBeNull();
  });

  it("is forgotten on null", () => {
    setTilePrivateOverride(NOTES, MINE);
    setTilePrivateOverride(NOTES, null);
    expect(tilePrivateOverrideOf(NOTES)).toBeNull();
  });
});
