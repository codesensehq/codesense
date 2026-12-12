// SPDX-License-Identifier: MIT
/**
 * A place beyond the window's own registers and mounts through the same component: a test-only
 * fourth area, beside the bottom, is listed with the others while the bottom's host draws as before.
 * With nothing bound it shows its own empty state under its own F6 stop, which offers the team's
 * open workspaces; the one picked is bound to it, and the area then draws that workspace's own tree
 * through a host of its own, which activating that workspace focuses, until it is unbound.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// The host as its F6 stop: it registers its landmark, as the real host does.
vi.mock("@/features/shell/components/tile-host-mount", async () => {
  const { useLandmark } = await import("@/shared/tiling/landmarks");
  return {
    TileHostMount: (props: {
      scope: string | null;
      landmark: Parameters<typeof useLandmark>[0];
      role?: string;
    }) => (
      <div
        ref={useLandmark(props.landmark)}
        data-tile-host-mount=""
        data-scope={props.scope ?? ""}
        data-landmark={props.landmark}
        data-role={props.role ?? "main"}
      />
    ),
  };
});

// The window's saved workspaces, as the picker beside main reads them, and its saved open.
const saved = vi.hoisted(() => ({ rows: [] as { id: string; name: string; open: boolean }[] }));
vi.mock("@/shared/stores/named-workspaces", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/stores/named-workspaces")>()),
  useNamedWorkspaces: () => saved.rows,
}));
const { openSavedInArea } = vi.hoisted(() => ({ openSavedInArea: vi.fn() }));
vi.mock("@/features/viewer/lib/named-workspaces-app", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/named-workspaces-app")>()),
  openSavedInArea,
}));

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", async (importOriginal) => {
  const real = await importOriginal<typeof import("sonner")>();
  return { ...real, toast: Object.assign(real.toast, { error: toastError }) };
});

import { workspaceKey } from "@/shared/lib/workspace-key";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  BOTTOM_SLOT_LANDMARK_ORDER,
  focusLandmark,
  registerLandmark,
} from "@/shared/tiling/landmarks";

import { focusedSlotArea, slotAreas, unbindArea, useSlotAreas } from "./slot-areas";
import { SlotFrame } from "./slot-frame";
import { WINDOW_PICKER_HINT, WINDOW_PICKER_NONE, WorkspaceSlot } from "./workspace-slot";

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
  saved.rows = [];
  openSavedInArea.mockReset();
  toastError.mockReset();
  useSlotAreas.setState({ areas: [], bindings: {}, focused: null });
  useUiStore.getState().setWorkspacePaletteOpen(false);
  useViewerStore.setState({
    workspaces: {},
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
});

function withWorkspace() {
  useViewerStore.setState({
    workspaces: { [TEAM]: [WS] },
    activeWorkspace: { [TEAM]: WS.id },
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
}

async function pick(fourth: HTMLElement) {
  const trigger = fourth.querySelector<HTMLElement>("[data-testid=slot-area-open-workspace]")!;
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  const item = await screen.findByRole("menuitem");
  act(() => void fireEvent.click(item));
}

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

it("with nothing open, the fourth area's empty state opens the workspace palette", () => {
  mountBoth();
  const fourth = screen.getByTestId("fourth");
  expect(fourth.querySelector("[data-slot-area-empty]")).not.toBeNull();
  expect(fourth).toHaveTextContent("No workspace here");
  expect(fourth).toHaveTextContent("Open a workspace first, then show it here.");
  expect(fourth.querySelector("[data-testid=slot-area-open-workspace]")).toBeNull();
  const open = fourth.querySelector<HTMLElement>("[data-testid=slot-area-open-palette]")!;
  expect(open).toHaveTextContent("Open a workspace");
  act(() => void fireEvent.click(open));
  expect(useUiStore.getState().workspacePaletteOpen).toBe(true);
});

it("with no team, the fourth area's empty state says where a workspace comes from, with no button", () => {
  render(
    <SlotFrame area="test-fourth" label="Fourth" teamKey={null} asSlot={false} strip={null}>
      <WorkspaceSlot teamKey={null} />
    </SlotFrame>,
  );
  const empty = document.querySelector<HTMLElement>("[data-slot-area-empty]")!;
  expect(empty).toHaveTextContent("Open a context repo, then open a workspace to show it here.");
  expect(empty.querySelector("[data-testid=slot-area-open-palette]")).toBeNull();
  expect(empty.querySelector("[data-testid=slot-area-open-workspace]")).toBeNull();
});

it("its empty state opens a picked workspace in this area, which draws its own tree until unbound", async () => {
  withWorkspace();
  mountBoth();
  const fourth = screen.getByTestId("fourth");
  expect(fourth).toHaveTextContent("Pick an open workspace to show it here.");
  expect(fourth.querySelector("[data-testid=slot-area-open-workspace]")).toHaveTextContent(
    "Open workspace here",
  );
  await pick(fourth);
  expect(useSlotAreas.getState().bindings).toEqual({ "test-fourth": KEY });
  expect(useViewerStore.getState().workspaceTileLayout[KEY]).toEqual({ kind: "leaf", id: WS.id });
  const host = fourth.querySelector<HTMLElement>("[data-tile-host-mount]")!;
  expect(host.dataset).toMatchObject({ scope: KEY, landmark: "area:test-fourth", role: "region" });
  expect(fourth.querySelector("[data-tile-body-layer]")).not.toBeNull();
  // The bottom's host still draws the team.
  const bottom = screen.getByTestId("bottom").querySelector<HTMLElement>("[data-tile-host-mount]")!;
  expect(bottom.dataset.scope).toBe(TEAM);

  // Activating the workspace it shows goes to it, and draws it nowhere else.
  act(() => void useViewerStore.getState().activateTrayWorkspace(TEAM, WS.id));
  expect(document.activeElement).toBe(host);
  expect(document.querySelectorAll(`[data-scope="${KEY}"]`)).toHaveLength(1);

  act(() => unbindArea("test-fourth"));
  expect(fourth.querySelector("[data-tile-host-mount]")).toBeNull();
  expect(fourth.querySelector("[data-slot-area-empty]")).not.toBeNull();
  expect(useViewerStore.getState().workspaceTileLayout).toEqual({});
});

it("an area going away gives its workspace back to the foreground", async () => {
  withWorkspace();
  const { unmount } = mountBoth();
  await pick(screen.getByTestId("fourth"));
  expect(useViewerStore.getState().boundWorkspaceKeys).toEqual([KEY]);
  unmount();
  expect(useSlotAreas.getState().bindings).toEqual({});
  expect(useViewerStore.getState().workspaceTileLayout).toEqual({});
  expect(useViewerStore.getState().boundWorkspaceKeys).toEqual([]);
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

const OTHER = { ...WS, id: "generic:/other", cwd: "/other" };

/** Main, the primary area, beside an area whose picker offers the window's workspaces. */
function mountBeside() {
  return render(
    <>
      <SlotFrame area="main" label="Main" teamKey={TEAM} asSlot={false} strip={null}>
        <WorkspaceSlot primary teamKey={TEAM} />
      </SlotFrame>
      <div data-testid="beside">
        <SlotFrame area="test-beside" label="Beside" teamKey={TEAM} asSlot={false} strip={null}>
          <WorkspaceSlot teamKey={TEAM} picker="window" />
        </SlotFrame>
      </div>
    </>,
  );
}

async function openPicker(beside: HTMLElement) {
  const trigger = beside.querySelector<HTMLElement>("[data-testid=slot-area-open-workspace]")!;
  expect(trigger).toHaveTextContent("Open workspace here");
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  return screen.findAllByRole("menuitem");
}

it("beside main, the picker lists the window's open and saved workspaces, all but main's", async () => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [WS, OTHER] },
    activeWorkspace: { [TEAM]: WS.id },
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
  saved.rows = [
    { id: "saved-1", name: "Release", open: false },
    { id: OTHER.id, name: "Other", open: true },
  ];
  mountBeside();
  const beside = screen.getByTestId("beside");
  expect(beside).toHaveTextContent(WINDOW_PICKER_HINT);
  const items = await openPicker(beside);
  expect(items.map((item) => item.textContent)).toEqual(["other", "Release"]);
  expect(screen.getByText("Open")).toBeInTheDocument();
  expect(screen.getByText("Saved")).toBeInTheDocument();
  // No palette: the picker is the area's one action.
  expect(beside.querySelector("[data-testid=slot-area-open-palette]")).toBeNull();
});

it("beside main, an open workspace picked moves here", async () => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [WS, OTHER] },
    activeWorkspace: { [TEAM]: WS.id },
    workspaceTileLayout: {},
    boundWorkspaceKeys: [],
  } as never);
  mountBeside();
  const [item] = await openPicker(screen.getByTestId("beside"));
  act(() => void fireEvent.click(item!));
  expect(useSlotAreas.getState().bindings).toEqual({
    "test-beside": workspaceKey(TEAM, OTHER),
  });
});

it("beside main, a saved workspace picked is opened, then shown here", async () => {
  withWorkspace();
  saved.rows = [{ id: "saved-1", name: "Release", open: false }];
  openSavedInArea.mockResolvedValue(undefined);
  mountBeside();
  const [item] = await openPicker(screen.getByTestId("beside"));
  expect(item).toHaveTextContent("Release");
  act(() => void fireEvent.click(item!));
  expect(openSavedInArea).toHaveBeenCalledWith(TEAM, "saved-1", "test-beside");
});

it("beside main, a saved workspace that can't open binds nothing and says why", async () => {
  withWorkspace();
  saved.rows = [{ id: "saved-1", name: "Release", open: false }];
  openSavedInArea.mockRejectedValue(new Error("it didn't open in this window."));
  mountBeside();
  const [item] = await openPicker(screen.getByTestId("beside"));
  act(() => void fireEvent.click(item!));
  await vi.waitFor(() =>
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't open the workspace: it didn't open in this window.",
    ),
  );
  expect(useSlotAreas.getState().bindings).toEqual({});
});

it("beside main, with nothing but main's workspace, it says so and draws no action", () => {
  withWorkspace();
  mountBeside();
  const beside = screen.getByTestId("beside");
  expect(beside).toHaveTextContent(WINDOW_PICKER_NONE);
  expect(beside.querySelector("[data-testid=slot-area-open-workspace]")).toBeNull();
  expect(beside.querySelector("[data-testid=slot-area-open-palette]")).toBeNull();
});

it("as a slot with nothing bound and no team, only its inert line draws", () => {
  render(
    <SlotFrame area="test-beside" label="Beside" teamKey={null} asSlot strip={null}>
      <WorkspaceSlot teamKey={null} picker="window" />
    </SlotFrame>,
  );
  expect(screen.getByTestId("test-beside-slot-no-workspace")).toHaveTextContent(
    "Beside · No workspace",
  );
  expect(screen.queryByRole("button", { name: /^Beside pane:/ })).toBeNull();
  const empty = document.querySelector<HTMLElement>("[data-slot-area-empty]")!;
  expect(empty.closest<HTMLElement>("[style]")!.style.display).toBe("none");
});

it("as a slot with nothing bound and a team, its ▾'s row heads its empty state, no line", () => {
  render(
    <SlotFrame area="test-beside" label="Beside" teamKey={TEAM} asSlot strip={null}>
      <WorkspaceSlot teamKey={TEAM} picker="window" />
    </SlotFrame>,
  );
  expect(screen.queryByTestId("test-beside-slot-no-workspace")).toBeNull();
  const row = screen.getByTestId("tile-tab-bar");
  expect(row.firstElementChild).toBe(
    screen.getByRole("button", { name: "Beside pane: no workspace. Pick a workspace" }),
  );
  const empty = document.querySelector<HTMLElement>("[data-slot-area-empty]")!;
  expect(row.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(empty.closest<HTMLElement>("[style]")).toBeNull();
});

it("hidden, the area lets focus go, though what held it is still in the page", () => {
  withWorkspace();
  const area = (shown: boolean) => (
    <SlotFrame area="test-fourth" label="Fourth" teamKey={TEAM} asSlot={false} strip={null}>
      <WorkspaceSlot teamKey={TEAM} shown={shown} />
    </SlotFrame>
  );
  const { rerender } = render(area(true));
  // Focus is in the area, as a focus move into its stop records it.
  act(() => useSlotAreas.setState({ focused: "test-fourth" }));
  expect(focusedSlotArea()).toBe("test-fourth");
  rerender(area(false));
  expect(focusedSlotArea()).toBeNull();
  expect(useSlotAreas.getState().focused).toBeNull();
});
