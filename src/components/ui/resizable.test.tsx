// SPDX-License-Identifier: MIT
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "./resizable";

describe("ResizableHandle", () => {
  it("draws what it is given inside the separator, beside its grip", () => {
    const { container } = render(
      <ResizablePanelGroup orientation="horizontal">
        <ResizablePanel id="a" />
        <ResizableHandle withHandle data-probe="">
          <span data-inside="" />
        </ResizableHandle>
        <ResizablePanel id="b" />
      </ResizablePanelGroup>,
    );
    const separator = container.querySelector('[data-slot="resizable-handle"]')!;
    expect(separator.hasAttribute("data-probe")).toBe(true);
    expect(separator.querySelector("[data-inside]")).not.toBeNull();
    expect(separator.querySelector(".rounded-lg")).not.toBeNull();
  });
});
