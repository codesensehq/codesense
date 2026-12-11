// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const stage = vi.hoisted(() => ({ now: null as { label: string; color?: string } | null }));
const open = vi.hoisted(() => vi.fn());

vi.mock("@/features/viewer/lib/team-surface-store", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/team-surface-store")>()),
  useTreeStoryStatusById: () => "status",
}));
vi.mock("@/shared/stores/status-taxonomy-store", async (original) => ({
  ...(await original<typeof import("@/shared/stores/status-taxonomy-store")>()),
  useStatusState: () => stage.now,
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles: open,
}));

import { StoryBadge } from "./workspaces-list";

beforeEach(() => {
  stage.now = null;
  open.mockClear();
});

it("shows a story's stage as its word, and no words for a story with none", () => {
  const { rerender } = render(<StoryBadge teamKey="acme:dev" storyId="BUG-142" />);
  const badge = screen.getByRole("button", { name: "Story BUG-142, no stage. Open story" });
  // No "no stage" on screen: a small story mark stands for the button.
  expect(badge.textContent).toBe("");
  expect(badge.querySelector("svg")).not.toBeNull();
  fireEvent.click(badge);
  expect(open).toHaveBeenCalledTimes(1);

  stage.now = { label: "Review" };
  rerender(<StoryBadge teamKey="acme:dev" storyId="BUG-142" />);
  expect(
    screen.getByRole("button", { name: "Story BUG-142, Review. Open story" }),
  ).toHaveTextContent("Review");
});
