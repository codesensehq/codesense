// SPDX-License-Identifier: MIT
/**
 * ⌘P's ⌥↵ group step: it lists the groups on screen (not one a span covers), focuses the one
 * chosen, then opens the waiting pick, which lands in the focused group.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";

vi.mock("../lib/tile-key-actions", () => ({
  tileGroupsOf: () => [
    { tileId: "t1", name: "Main", nameIsDefault: true },
    { tileId: "t2", name: "Research", nameIsDefault: false },
    { tileId: "t3", name: "Hidden", nameIsDefault: true, coveredBy: "Main" },
  ],
}));

import { QuickOpenGroupStep } from "./quick-open-group-step";

beforeEach(() => useTileFocus.setState({ byTeam: {} }));

it("lists the groups on screen, focuses the one chosen, then opens the pick", () => {
  const onPick = vi.fn();
  render(
    <QuickOpenGroupStep
      teamKey="acme:core"
      pick="builtin:Settings"
      onPick={onPick}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
    "MainGroup",
    "ResearchGroup",
  ]);
  fireEvent.click(screen.getByRole("option", { name: /Research/ }));
  expect(focusOfTeam(useTileFocus.getState().byTeam, "acme:core").focused).toBe("t2");
  expect(onPick).toHaveBeenCalledWith("builtin:Settings");
});

it("asks nothing with no pick waiting", () => {
  render(<QuickOpenGroupStep teamKey="acme:core" pick={null} onPick={vi.fn()} onClose={vi.fn()} />);
  expect(screen.queryByRole("option")).toBeNull();
});
