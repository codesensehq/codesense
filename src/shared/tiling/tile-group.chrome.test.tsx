// SPDX-License-Identifier: MIT
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TileGroup } from "./tile-group";

// The tiles' chrome: the divider between two tiles is a 1 px rule with a 4 px grab strip
// and a 4 px grip, in theme colours. Rendered with the real resizable wrapper.
describe("the divider between tiles", () => {
  it("is 4 px to grab, with a 4 px grip, along a row and down a column", () => {
    for (const direction of ["row", "column"] as const) {
      const view = render(
        <TileGroup
          tiles={[{ key: "doc:acme:core/a.md" }, { key: "doc:acme:core/b.md" }]}
          direction={direction}
          sizes={[]}
          onSizesCommit={vi.fn()}
          renderTile={(t) => <span>{t.key}</span>}
        />,
      );
      const dividers = view.container.querySelectorAll<HTMLElement>(
        '[data-slot="resizable-handle"]',
      );
      expect(dividers).toHaveLength(1);
      const divider = dividers[0];
      const strip = direction === "row" ? "after:w-1" : "aria-[orientation=horizontal]:after:h-1";
      expect(divider.className.split(" ")).toContain(strip);
      expect(divider.firstElementChild?.className.split(" ")).toContain("w-1");
      expect(divider.className).toContain("bg-[var(--cs-sidebar-border");
      view.unmount();
    }
  });
});
