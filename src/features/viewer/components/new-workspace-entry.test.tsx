// SPDX-License-Identifier: MIT
/**
 * "New workspace" with the bottom slot on: each entry point names the slot ("New workspace in
 * Bottom") and opens through `newNamedWorkspace`, which shows the workspace, focused, in the one
 * tile host: the bottom slot's. With the slot off each reads "New workspace" as before, and the
 * strip has no + of its own.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, waitFor } from "@/test-utils";

const made = vi.hoisted(() => ({
  newNamedWorkspace: vi.fn<(teamKey: string) => Promise<string | null>>(async () => "ws:new"),
}));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
vi.mock("@/features/shell/components/tile-host-mount", () => ({ useTilesFlag: () => true }));
vi.mock("../hooks/use-waiting-set", async (original) => ({
  ...(await original<typeof import("../hooks/use-waiting-set")>()),
  useWaitingItems: () => [],
  useWaitingSessions: () => new Set(),
}));
vi.mock("@/features/inbox/hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("@/features/inbox/hooks/use-inbox-sessions")>()),
  useWatchInboxSessions: () => {},
}));
vi.mock("../lib/named-workspaces-app", async (original) => ({
  ...(await original<typeof import("../lib/named-workspaces-app")>()),
  newNamedWorkspace: made.newNamedWorkspace,
}));

import {
  buildStaticItems,
  dispatchSelection,
  type CommandPaletteHandlers,
} from "@/features/home-base/command-palette/command-palette-items";
import { focusedWorkspaceOf } from "@/shared/hooks/use-active-workspace-context";
import { WorkspacesList } from "@/features/workspaces-nav/components/workspaces-list";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { OpenWorkStrip } from "./open-work-strip";
import { TEAM, seedStrip, storyWs } from "./test-utils/open-work-strip";

const slot = (on: boolean) =>
  act(() => useViewerStore.getState().applyLayout({ kind: "bottomSlot", on }));

async function groupMenuItem(name: RegExp) {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Group menu/ }), { key: "Enter" });
  await screen.findByRole("menu");
  return screen.getByRole("menuitem", { name });
}

beforeEach(() => {
  made.newNamedWorkspace.mockClear();
  seedStrip([storyWs("1")]);
});
afterEach(() => slot(false));

describe("New workspace with the bottom slot", () => {
  it("the strip's +: there only as the slot, it reads the slot and opens a workspace there", async () => {
    const { unmount } = render(<OpenWorkStrip teamKey={TEAM} />);
    await waitFor(() => expect(screen.getByTestId("open-work-strip")).toBeInTheDocument());
    expect(screen.queryByTestId("strip-new-workspace")).toBeNull();
    unmount();

    slot(true);
    render(<OpenWorkStrip teamKey={TEAM} />);
    const plus = await screen.findByRole("button", { name: "New workspace in Bottom" });
    // Its name is the shared tooltip's, not a native one.
    expect(plus).not.toHaveAttribute("title");
    expect(plus).toHaveAttribute("data-slot", "tooltip-trigger");
    fireEvent.click(plus);
    expect(made.newNamedWorkspace).toHaveBeenCalledWith(TEAM);
  });

  it("the strip's +: a double click makes one workspace", async () => {
    let done!: (id: string) => void;
    made.newNamedWorkspace.mockImplementationOnce(
      () => new Promise<string>((resolve) => (done = resolve)),
    );
    slot(true);
    render(<OpenWorkStrip teamKey={TEAM} />);
    const plus = await screen.findByRole("button", { name: "New workspace in Bottom" });
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(made.newNamedWorkspace).toHaveBeenCalledOnce();
    await act(async () => done("ws:new"));
    fireEvent.click(plus);
    expect(made.newNamedWorkspace).toHaveBeenCalledTimes(2);
  });

  it("the strip's +: the new workspace lands focused in the bottom slot", async () => {
    const real = await vi.importActual<typeof import("../lib/named-workspaces-app")>(
      "../lib/named-workspaces-app",
    );
    made.newNamedWorkspace.mockImplementationOnce(real.newNamedWorkspace);
    slot(true);
    render(<OpenWorkStrip teamKey={TEAM} />);
    fireEvent.click(await screen.findByRole("button", { name: "New workspace in Bottom" }));
    const id = await made.newNamedWorkspace.mock.results[0].value;
    expect(id).toMatch(/^ws:/);
    const state = useViewerStore.getState();
    expect(state.terminalLayout.bottomSlot).toBe(true);
    expect(focusedWorkspaceOf(state, TEAM)?.id).toBe(id);
  });

  it("the strip's group menu: its row reads the slot as the slot, and opens a workspace", async () => {
    const { unmount } = render(<OpenWorkStrip teamKey={TEAM} />);
    expect(await groupMenuItem(/^New workspace$/)).toBeInTheDocument();
    unmount();

    slot(true);
    render(<OpenWorkStrip teamKey={TEAM} />);
    fireEvent.click(await groupMenuItem(/^New workspace in Bottom$/));
    expect(made.newNamedWorkspace).toHaveBeenCalledWith(TEAM);
  });

  it("the Workspaces tab's +: it reads the slot as the slot, and opens a workspace", async () => {
    const { unmount } = render(<WorkspacesList teamKey={TEAM} />);
    expect(screen.getByRole("button", { name: "New workspace" })).toBeInTheDocument();
    unmount();

    slot(true);
    render(<WorkspacesList teamKey={TEAM} />);
    const plus = screen.getByRole("button", { name: "New workspace in Bottom" });
    expect(plus).toHaveAttribute("title", "New workspace in Bottom");
    fireEvent.click(plus);
    expect(made.newNamedWorkspace).toHaveBeenCalledWith(TEAM);
  });

  it("the palette: its row reads the slot as the slot, and running it makes a workspace", () => {
    const row = (bottomSlot: boolean) =>
      buildStaticItems({
        teams: [],
        accounts: [],
        recentEpics: [],
        canAttach: false,
        canAddMachine: false,
        routineRunsWaiting: 0,
        canNewWorkspace: true,
        bottomSlot,
      }).find((item) => item.id === "new-named-workspace")!;
    expect(row(false).label).toBe("New workspace");
    expect(row(true).label).toBe("New workspace in Bottom");
    const newNamedWorkspace = vi.fn();
    const handlers = { newNamedWorkspace } as unknown as CommandPaletteHandlers;
    expect(dispatchSelection(row(true).id, handlers, null)).toBe(true);
    expect(newNamedWorkspace).toHaveBeenCalledOnce();
  });
});
