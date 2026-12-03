// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/features/shell/lib/inbox-waiting", () => ({ useInboxWaiting: () => 0 }));

import { LeftNavToggle } from "./left-nav-toggle";

describe("LeftNavToggle", () => {
  it("offers Context, Agents and Workspaces in that order, named for the reader", () => {
    render(<LeftNavToggle view="context" onChange={() => {}} />);
    const group = screen.getByRole("radiogroup");
    expect(group.getAttribute("aria-label")).toBe("Nav: Context, Agents or Workspaces");
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("data-nav-view"))).toEqual([
      "context",
      "agents",
      "workspaces",
    ]);
    expect(radios.map((r) => r.textContent)).toEqual(["Context", "Agents", "Workspaces"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
  });

  it("steps through the views in nav order with the arrow keys", () => {
    const onChange = vi.fn();
    render(<LeftNavToggle view="context" onChange={onChange} />);
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith("agents");
    fireEvent.keyDown(screen.getByRole("radiogroup"), { key: "ArrowLeft" });
    expect(onChange).toHaveBeenLastCalledWith("workspaces");
  });
});
