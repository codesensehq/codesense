// SPDX-License-Identifier: MIT
/**
 * The right slot is the bottom's frame and the main area's host, at the side, with no label bar:
 * with no context repo an inert line, no ▾ and no tab stop; with a team and nothing bound a row
 * holding only its workspace ▾ ("Pick a workspace") over its empty state; bound, the workspace's
 * own tree through the one tile host, the ▾ handed to it to start its top-left tile's row. When
 * the workspace closes, the slot goes back to its empty row.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/features/shell/components/tile-host-mount", async () => {
  const { useLandmark } = await import("@/shared/tiling/landmarks");
  return {
    TileHostMount: (props: {
      scope: string | null;
      landmark: Parameters<typeof useLandmark>[0];
      leading?: React.ReactNode;
    }) => (
      <div ref={useLandmark(props.landmark)} data-tile-host-mount="" data-scope={props.scope ?? ""}>
        {props.leading}
      </div>
    ),
  };
});

import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { sendWorkspaceToArea, useSlotAreas } from "./slot-areas";
import { SlotFrame } from "./slot-frame";
import { WorkspaceSlot } from "./workspace-slot";

const TEAM = "acme:alpha";
const WS = {
  id: "generic:/repo",
  kind: "generic" as const,
  cwd: "/repo",
  status: "ready" as const,
};
const KEY = workspaceKey(TEAM, WS);

afterEach(() => {
  cleanup();
  useSlotAreas.setState({ areas: [], bindings: {}, focused: null });
  useViewerStore.setState({
    workspaces: {},
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
});

/** The right column as the workbench draws it. */
function Right({ teamKey }: { teamKey: string | null }) {
  return (
    <SlotFrame area={RIGHT_AREA} label="Right" teamKey={teamKey} asSlot>
      <WorkspaceSlot teamKey={teamKey} />
    </SlotFrame>
  );
}

function withWorkspace() {
  useViewerStore.setState({
    workspaces: { [TEAM]: [WS] },
    activeWorkspace: { [TEAM]: WS.id },
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
}

const frame = () => document.querySelector<HTMLElement>(`[data-workspace-slot='${RIGHT_AREA}']`)!;
const host = () => frame().querySelector<HTMLElement>("[data-tile-host-mount]");

const switcher = () => screen.queryByRole("button", { name: /^Right pane:/ });

it("with no context repo, an inert line named for the slot, no ▾, no tab stop and no host", () => {
  render(<Right teamKey={null} />);
  const line = screen.getByTestId(`${RIGHT_AREA}-slot-no-workspace`);
  expect(line).toHaveTextContent("Right · No workspace");
  expect(line).not.toHaveAttribute("tabindex");
  expect(switcher()).toBeNull();
  expect(frame().querySelector("[data-slot-label]")).toBeNull();
  expect(frame()).toHaveAttribute("data-slot-at-rest");
});

it("with a team and nothing bound, one row holding the ▾ over its empty state", () => {
  withWorkspace();
  render(<Right teamKey={TEAM} />);
  const row = screen.getByTestId("tile-tab-bar");
  expect(row.firstElementChild).toBe(switcher());
  expect(switcher()).toHaveTextContent("Pick a workspace");
  expect(frame().querySelector("[data-slot-area-empty]")).not.toBeNull();
  expect(screen.queryByTestId(`${RIGHT_AREA}-slot-no-workspace`)).toBeNull();
});

it("bound, the workspace's own tree carries the ▾; closed, back to the empty row", () => {
  withWorkspace();
  render(<Right teamKey={TEAM} />);
  act(() => void sendWorkspaceToArea(KEY, RIGHT_AREA));
  expect(host()).toHaveAttribute("data-scope", KEY);
  expect(host()!.contains(switcher())).toBe(true);
  expect(frame().querySelector("[data-slot-area-empty]")).toBeNull();
  expect(frame()).not.toHaveAttribute("data-slot-at-rest");

  // The workspace closes: its tree goes, and the slot is at rest again.
  act(() =>
    useViewerStore.setState({ workspaces: { [TEAM]: [] }, workspaceTileLayout: {} } as never),
  );
  expect(useSlotAreas.getState().bindings[RIGHT_AREA]).toBeUndefined();
  expect(frame()).toHaveAttribute("data-slot-at-rest");
  expect(screen.getByTestId("tile-tab-bar").firstElementChild).toBe(switcher());
});
