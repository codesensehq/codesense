// SPDX-License-Identifier: MIT
/**
 * A folded tile's rail face draws no text sideways: the front tab's icon, and a count once the
 * tile holds two tabs or more. The name is the rail's tooltip and accessible name, never drawn.
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { railNameOf, TileRailFace, type TileTab } from "./tile-tab-bar";

const DOC: TileTab = { key: "file:docs/plans/a.md", kind: "file", name: "docs/plans/a.md" };

describe("a folded tile's rail face", () => {
  it("draws the front tab's icon and no name", () => {
    const { container } = render(<TileRailFace tab={DOC} count={1} />);
    expect(container.querySelector("svg")).not.toBeNull();
    expect(container.textContent).toBe("");
    expect(container.querySelector("[data-tile-rail-count]")).toBeNull();
  });

  it("adds the tile's tab count from two tabs", () => {
    const { container } = render(<TileRailFace tab={DOC} count={3} />);
    expect(container.querySelector("[data-tile-rail-count]")?.textContent).toBe("3");
    expect(container.textContent).toBe("3");
  });

  it("names the rail with the tab's full name", () => {
    expect(railNameOf(DOC)).toBe("docs/plans/a.md");
    expect(railNameOf({ ...DOC, fullName: "Plan A (docs)" })).toBe("Plan A (docs)");
  });
});
