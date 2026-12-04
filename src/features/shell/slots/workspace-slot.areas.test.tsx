// SPDX-License-Identifier: MIT
/**
 * A place beyond the window's own registers and mounts through the same component: a test-only
 * fourth area, beside the bottom, shows the slot's empty state under its own F6 stop and is listed
 * with the others, while the bottom's host draws as before. Nothing binds it a workspace yet.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/features/shell/components/tile-host-mount", () => ({
  TileHostMount: (props: { scope: string | null; landmark: string; role?: string }) => (
    <div
      data-tile-host-mount=""
      data-scope={props.scope ?? ""}
      data-landmark={props.landmark}
      data-role={props.role ?? "main"}
    />
  ),
}));

import { useUiStore } from "@/shared/stores/ui-store";
import {
  BOTTOM_SLOT_LANDMARK_ORDER,
  focusLandmark,
  registerLandmark,
} from "@/shared/tiling/landmarks";

import { slotAreas, useSlotAreas } from "./slot-areas";
import { WorkspaceSlot } from "./workspace-slot";

const TEAM = "acme:alpha";

afterEach(() => {
  cleanup();
  useSlotAreas.setState({ areas: [], bindings: {} });
  useUiStore.getState().setWorkspacePaletteOpen(false);
});

function mountBoth() {
  return render(
    <>
      <div data-testid="bottom">
        <WorkspaceSlot area="bottom" primary landmark="tiles" teamKey={TEAM} />
      </div>
      <div data-testid="fourth">
        <WorkspaceSlot area="test-fourth" landmark="area:test-fourth" teamKey={TEAM} />
      </div>
    </>,
  );
}

it("registers beside the bottom and is listed with it, until it unmounts", () => {
  const { unmount } = mountBoth();
  expect(slotAreas()).toEqual([
    { id: "bottom", primary: true, landmark: "tiles" },
    { id: "test-fourth", primary: false, landmark: "area:test-fourth" },
  ]);
  unmount();
  expect(slotAreas()).toEqual([]);
});

it("the bottom's host draws the team as before, and the fourth area draws no second one", () => {
  mountBoth();
  const hosts = document.querySelectorAll<HTMLElement>("[data-tile-host-mount]");
  expect(hosts).toHaveLength(1);
  expect(screen.getByTestId("bottom")).toContainElement(hosts[0]!);
  expect(hosts[0]!.dataset).toMatchObject({ scope: TEAM, landmark: "tiles", role: "main" });
});

it("with nothing bound, the fourth area shows the slot's empty state, which opens the workspace picker", () => {
  mountBoth();
  const fourth = screen.getByTestId("fourth");
  expect(fourth.querySelector("[data-testid=terminal-empty-state]")).not.toBeNull();
  // Only the way to a workspace: no agent to start in an area nothing is bound to.
  expect(fourth.querySelector("[data-testid=terminal-empty-state-start-agent]")).toBeNull();
  fireEvent.click(fourth.querySelector("[data-testid=terminal-empty-state-open]")!);
  expect(useUiStore.getState().workspacePaletteOpen).toBe(true);
});

it("the fourth area's empty state is its own F6 stop, after the tiles", () => {
  mountBoth();
  const tiles = document.body.appendChild(document.createElement("div"));
  tiles.appendChild(document.createElement("button")).focus();
  const unregister = registerLandmark("tiles", tiles);
  try {
    act(() => void focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER));
    expect(screen.getByTestId("fourth")).toContainElement(document.activeElement as HTMLElement);
    act(() => void focusLandmark(1, BOTTOM_SLOT_LANDMARK_ORDER));
    expect(tiles).toContainElement(document.activeElement as HTMLElement);
  } finally {
    unregister();
    tiles.remove();
  }
});
