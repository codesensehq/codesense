// SPDX-License-Identifier: MIT
/**
 * The right slot is the bottom's frame and the main area's host, at the side: with no context repo
 * an inert, named dash; with a team and nothing bound its label at rest (a pick, never a blank
 * column); bound, its strip over the workspace's own tree through the one tile host. When the
 * workspace closes, the slot goes back to its label.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/features/shell/components/tile-host-mount", async () => {
  const { useLandmark } = await import("@/shared/tiling/landmarks");
  return {
    TileHostMount: (props: {
      scope: string | null;
      landmark: Parameters<typeof useLandmark>[0];
    }) => (
      <div
        ref={useLandmark(props.landmark)}
        data-tile-host-mount=""
        data-scope={props.scope ?? ""}
      />
    ),
  };
});

import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { SlotLabel } from "@/features/viewer/components/slot-label";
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
    <SlotFrame
      area={RIGHT_AREA}
      label="Right"
      teamKey={teamKey}
      asSlot
      upright
      strip={
        <div data-testid="right-strip">
          {teamKey && <SlotLabel slot="right" teamKey={teamKey} />}
        </div>
      }
      rest={teamKey && <SlotLabel slot="right" upright teamKey={teamKey} />}
    >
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

it("with no context repo, an inert dash named for the slot, no label and no host shown", () => {
  render(<Right teamKey={null} />);
  const note = screen.getByRole("note", { name: "Right · No workspace" });
  expect(note).not.toHaveAttribute("tabindex");
  expect(frame().querySelector("[data-slot-label]")).toBeNull();
  expect(frame()).toHaveAttribute("data-slot-at-rest");
});

it("with a team and nothing bound, its label at rest offers the pick", () => {
  withWorkspace();
  render(<Right teamKey={TEAM} />);
  const rest = frame().querySelector<HTMLElement>("[data-slot-label-at-rest]");
  expect(rest).not.toBeNull();
  expect(rest!.querySelector("[data-slot-label-chevron]")).not.toBeNull();
  expect(screen.queryByTestId("right-strip")).toBeNull();
  expect(screen.queryByRole("note")).toBeNull();
});

it("bound, its strip over the workspace's own tree; closed, back to its label", () => {
  withWorkspace();
  render(<Right teamKey={TEAM} />);
  act(() => void sendWorkspaceToArea(KEY, RIGHT_AREA));
  expect(screen.getByTestId("right-strip")).toBeInTheDocument();
  expect(host()).toHaveAttribute("data-scope", KEY);
  expect(frame()).not.toHaveAttribute("data-slot-at-rest");

  // The workspace closes: its tree goes, and the slot is at rest again.
  act(() =>
    useViewerStore.setState({ workspaces: { [TEAM]: [] }, workspaceTileLayout: {} } as never),
  );
  expect(useSlotAreas.getState().bindings[RIGHT_AREA]).toBeUndefined();
  expect(frame()).toHaveAttribute("data-slot-at-rest");
  expect(frame().querySelector("[data-slot-label-at-rest]")).not.toBeNull();
});
