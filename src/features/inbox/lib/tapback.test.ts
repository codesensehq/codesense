// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { tapbackCorner, tapbackCount, tapbackLabel, tapbackNames } from "./tapback";

const group = (reactors: string[], mine = reactors.includes("human")) => ({
  emoji: "👍",
  order: 0,
  reactors,
  mine,
});
const label = (r: string) => r.toUpperCase();

describe("tapback helpers", () => {
  it("names the reactors, you first", () => {
    expect(tapbackNames(group(["builder", "human"]), label)).toEqual(["you", "BUILDER"]);
    expect(tapbackNames(group(["builder"]), label)).toEqual(["BUILDER"]);
  });

  it("labels a tapback with its emoji and names", () => {
    expect(tapbackLabel(group(["human", "builder"]), label)).toBe("👍 by you and BUILDER");
    expect(tapbackLabel(group(["builder"]), label)).toBe("👍 by BUILDER");
    expect(tapbackLabel(group(["a", "b", "c", "human"]), label)).toBe("👍 by you, A and 2 others");
  });

  it("counts only when more than one person reacted", () => {
    expect(tapbackCount(group(["builder"]))).toBeNull();
    expect(tapbackCount(group(["builder", "human"]))).toBe(2);
  });

  it("puts a tapback on the top-left of your own message, the top-right of another's", () => {
    expect(tapbackCorner(true)).toBe("top-left");
    expect(tapbackCorner(false)).toBe("top-right");
    expect(tapbackCorner(undefined)).toBe("top-right");
  });
});
