// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { railLook, railName } from "./rail-look";

describe("the rail buttons' looks", () => {
  it("closed is a muted icon with no dot and no bar, not pressed", () => {
    expect(railLook("closed")).toEqual({
      icon: "text-muted-foreground",
      dot: false,
      bar: false,
      pressed: false,
      description: "Not open",
    });
  });

  it("open elsewhere is a foreground icon with a dot, not pressed", () => {
    expect(railLook("elsewhere")).toMatchObject({
      icon: "text-foreground",
      dot: true,
      bar: false,
      pressed: false,
      description: "Open in another tile",
    });
  });

  it("focused is an accent icon with the edge bar, pressed", () => {
    expect(railLook("focused")).toMatchObject({
      icon: "text-accent",
      dot: false,
      bar: true,
      pressed: true,
      description: "Open, focused",
    });
  });

  it("names the tile and where a press opens it, whatever the state", () => {
    expect(railName("Foreman")).toBe("Foreman, open in right area");
  });
});
