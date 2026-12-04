// SPDX-License-Identifier: MIT
/**
 * A place beyond the window's own registers and mounts through the same component: a test-only
 * fourth area, beside the bottom, shows the slot's empty state under its own F6 stop and is listed
 * with the others, while the bottom's host draws as before. Nothing binds it a workspace yet.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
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

import {
  BOTTOM_SLOT_LANDMARK_ORDER,
  focusLandmark,
  registerLandmark,
} from "@/shared/tiling/landmarks";

import { slotAreas, useSlotAreas } from "./slot-areas";
import { SlotFrame } from "./slot-frame";
import { WorkspaceSlot } from "./workspace-slot";

const TEAM = "acme:alpha";

afterEach(() => {
  cleanup();
  useSlotAreas.setState({ areas: [], bindings: {} });
});

function mountBoth() {
  return render(
    <>
      <div data-testid="bottom">
        <SlotFrame area="bottom" label="Bottom" teamKey={TEAM} asSlot={false} strip={null}>
          <WorkspaceSlot primary teamKey={TEAM} />
        </SlotFrame>
      </div>
      <div data-testid="fourth">
        <SlotFrame area="test-fourth" label="Fourth" teamKey={TEAM} asSlot={false} strip={null}>
          <WorkspaceSlot teamKey={TEAM} />
        </SlotFrame>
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

it("only the primary area draws the foreground's chrome: the team's grid over its host", () => {
  mountBoth();
  const grids = document.querySelectorAll<HTMLElement>("[data-cli-team]");
  expect([...grids].map((grid) => grid.dataset.cliTeam)).toEqual([TEAM]);
  expect(screen.getByTestId("bottom")).toContainElement(grids[0]!);
});

it("with nothing bound, the fourth area shows the slot's empty state, with no action", () => {
  mountBoth();
  const fourth = screen.getByTestId("fourth");
  expect(fourth.querySelector("[data-testid=terminal-empty-state]")).not.toBeNull();
  // Nothing can bind it a workspace, and the picker opens into the primary area: no action.
  expect(fourth.querySelector("[data-testid=terminal-empty-state-start-agent]")).toBeNull();
  expect(fourth.querySelector("[data-testid=terminal-empty-state-open]")).toBeNull();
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

it("draws only inside a SlotFrame, which names its area: outside one it throws", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(() => render(<WorkspaceSlot teamKey={TEAM} />)).toThrow(/inside a SlotFrame/);
  } finally {
    error.mockRestore();
  }
  expect(slotAreas()).toEqual([]);
});
