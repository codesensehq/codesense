// SPDX-License-Identifier: MIT
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TabFace } from "./agent-tab-label";

const FACE = { kind: "mark", text: "A", color: null } as const;

describe("an agent tab's face", () => {
  it("wears the present ring while the person lets the agent use their apps, as in the list", () => {
    const { container, rerender } = render(<TabFace face={FACE} active={false} />);
    const face = () => container.querySelector(".ag-tab-face")!;
    expect(face()).not.toHaveAttribute("data-present");
    rerender(<TabFace face={FACE} active={false} present />);
    expect(face()).toHaveAttribute("data-present", "true");
  });
});
