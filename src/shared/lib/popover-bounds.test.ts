// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { appPopoverBounds } from "./popover-bounds";

function box(el: HTMLElement, top: number, bottom: number) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    top,
    bottom,
    left: 0,
    right: 1200,
    height: bottom - top,
    width: 1200,
    x: 0,
    y: top,
    toJSON: () => "",
  });
}

function shell(slot: boolean) {
  document.body.innerHTML = `
    <div data-testid="workbench">
      <div data-testid="terminal-section" ${slot ? "data-bottom-slot" : ""}>
        <div data-workspace-bar></div>
      </div>
    </div>`;
  const content = document.querySelector<HTMLElement>("[data-testid=workbench]")!;
  const bar = document.querySelector<HTMLElement>("[data-workspace-bar]")!;
  box(content, 40, 900);
  box(bar, slot ? 500 : 868, slot ? 532 : 900);
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("appPopoverBounds", () => {
  it("stops above the workspace bar pinned to the window's bottom", () => {
    shell(false);
    expect(appPopoverBounds()).toEqual({ top: 40, left: 0, right: 1200, bottom: 868 });
  });

  it("as the bottom slot's top row, the bar is no floor: the slot below it is usable", () => {
    shell(true);
    expect(appPopoverBounds()).toEqual({ top: 40, left: 0, right: 1200, bottom: 900 });
  });
});
