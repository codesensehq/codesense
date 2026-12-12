// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { memorableNameFromString } from "@/features/viewer/lib/memorable-name";
import {
  defaultGroupName,
  groupNamesOf,
  groupHeaderName,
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
  it("equals the memorable name its terminal tab gets: a group opened from it has its session for its id", () => {
    const names = groupNamesOf(SCOPE, [SESSION]);
    expect(names.get(SESSION)).toBe(memorableNameFromString(SESSION));
    expect(defaultGroupName(SESSION, new Set())).toBe(memorableNameFromString(SESSION));
  });

  it("is seeded by the group's own tile id, never a tab", () => {
    expect(groupSeedOf("tile-1")).toBe("tile-1");
    expect(groupNamesOf(SCOPE, ["tile-1"]).get("tile-1")).toBe(memorableNameFromString("tile-1"));
  });

  it("is the group's own default where no name is read, never its shown tab's", () => {
    expect(groupHeaderName("browser:ur0wct", null)).toBe(memorableNameFromString("browser:ur0wct"));
    expect(groupHeaderName("browser:ur0wct", "Plans")).toBe("Plans");
  });

  it("is made unique with #2 on the seed, and a rename wins", () => {
    const names = groupNamesOf(SCOPE, ["a", "b"], [memorableNameFromString("a")]);
    expect(names.get("a")).toBe(memorableNameFromString("a#2"));
    useTileGroupNames.getState().set(SCOPE, "a", "Plans");
    expect(groupNamesOf(SCOPE, ["a", "b"]).get("a")).toBe("Plans");
  });

  it("is told as a default by its tile id, or by its first terminal's session as before", () => {
    expect(isDefaultGroupName("tile-1", memorableNameFromString("tile-1"))).toBe(true);
    expect(isDefaultGroupName("tile-1", memorableNameFromString(SESSION), [DOC, SESSION])).toBe(
      true,
    );
    expect(isDefaultGroupName("tile-1", "Plans", [SESSION])).toBe(false);
  });
});

it("makes a workspace tile's own default unique too, as any default is", () => {
  const names = groupNamesOf("acme:dev", ["w1", "w2"], [], {}, () => "codesense");
  expect([...names.values()]).toEqual(["codesense", "codesense #2"]);
});
