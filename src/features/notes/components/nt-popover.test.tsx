// SPDX-License-Identifier: MIT
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { NtPopover, NtPopoverAnchor, NtPopoverContent } from "./nt-popover";

describe("NtPopoverContent", () => {
  it("draws over the page from the body, not inside the tile that opened it", () => {
    render(
      <div data-tile-body="t" data-focus-tile="tile-t" data-focus-pane="pane-p" className="isolate">
        <NtPopover open>
          <NtPopoverAnchor>
            <span>anchor</span>
          </NtPopoverAnchor>
          <NtPopoverContent aria-label="Float">
            <button data-nt-row>Row</button>
          </NtPopoverContent>
        </NtPopover>
      </div>,
    );
    const content = screen.getByRole("dialog", { name: "Float" });
    expect(content.closest("[data-tile-body]")).toBeNull();
    expect(content.parentElement?.parentElement).toBe(document.body);
    // Focus in it still counts as in the tile and pane that opened it.
    expect(content.getAttribute("data-focus-tile")).toBe("tile-t");
    expect(content.getAttribute("data-focus-pane")).toBe("pane-p");
  });
});
