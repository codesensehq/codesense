// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { memorableNameFromString } from "@/features/viewer/lib/memorable-name";
import {
  defaultGroupName,
  groupNamesOf,
  groupSeedOf,
  isDefaultGroupName,
  useTileGroupNames,
} from "@/features/viewer/lib/tile-group-names";

const SCOPE = "org:team|ws";
/** A terminal tab's session id, as the host names a new tab from it. */
const SESSION = "term-tab-7f3a";
const DOC = "doc:notes.md";

beforeEach(() => useTileGroupNames.setState({ byScope: {} }));

describe("an unnamed group's default name", () => {
  it("equals the memorable name its terminal tab gets from its session", () => {
    const names = groupNamesOf(SCOPE, ["tile-1"], [], undefined, () => [SESSION]);
    expect(names.get("tile-1")).toBe(memorableNameFromString(SESSION));
    expect(defaultGroupName(SESSION, new Set())).toBe(memorableNameFromString(SESSION));
  });

  it("is seeded by the first terminal tab, not the shown one, so it holds as tabs switch", () => {
    const tabs = [DOC, SESSION, "term-tab-9b"];
    expect(groupSeedOf("tile-1", tabs)).toBe(SESSION);
    const names = groupNamesOf(SCOPE, ["tile-1"], [], undefined, () => tabs);
    expect(names.get("tile-1")).toBe(memorableNameFromString(SESSION));
  });

  it("falls back to the tile id for a group with no terminal tab", () => {
    expect(groupSeedOf("tile-1", [DOC])).toBe("tile-1");
    const names = groupNamesOf(SCOPE, ["tile-1"], [], undefined, () => [DOC]);
    expect(names.get("tile-1")).toBe(memorableNameFromString("tile-1"));
    expect(groupNamesOf(SCOPE, ["tile-1"]).get("tile-1")).toBe(memorableNameFromString("tile-1"));
  });

  it("is made unique with #2 on the seed, and a rename wins", () => {
    const same = () => [SESSION];
    const names = groupNamesOf(SCOPE, ["a", "b"], [], undefined, same);
    expect(names.get("a")).toBe(memorableNameFromString(SESSION));
    expect(names.get("b")).toBe(memorableNameFromString(`${SESSION}#2`));
    useTileGroupNames.getState().set(SCOPE, "a", "Plans");
    expect(groupNamesOf(SCOPE, ["a", "b"], [], undefined, same).get("a")).toBe("Plans");
  });

  it("is told as a default by its tile id or its terminal's session", () => {
    expect(isDefaultGroupName("tile-1", memorableNameFromString("tile-1"))).toBe(true);
    expect(isDefaultGroupName("tile-1", memorableNameFromString(SESSION), [DOC, SESSION])).toBe(
      true,
    );
    expect(isDefaultGroupName("tile-1", "Plans", [SESSION])).toBe(false);
  });
});
