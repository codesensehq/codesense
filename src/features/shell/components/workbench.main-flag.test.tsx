// SPDX-License-Identifier: MIT
/**
 * Main's slot flag, as the window draws it: each cell of the flag table boots the workbench
 * through the real flag reads and the boot mirror. An off cell draws the window as it was before
 * main's slot existed: its snapshot was taken on that code, and must still match. An on cell draws
 * main's slot beside the team's nav, with no team viewer, split divider or full screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";

import { TooltipProvider } from "@/components/ui/tooltip";
import { installMockBackend } from "@/app/mock/install";
import { MOCK_ORG_SLUG } from "@/app/mock/fixtures";
import { resetTileKeysForTests } from "@/features/viewer/lib/tile-key-actions";
import { resetTilesBottomSlotForTests } from "@/shared/lib/tiles-bottom-slot";
import { resetTilesMainWorkspaceForTests } from "@/shared/lib/tiles-main-workspace";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** The flag's inputs: the tiles flag, the saved settings (or a failed read) and the channel. */
const h = vi.hoisted(() => ({
  tiles: true,
  settings: {} as Record<string, unknown> | "fail",
}));
vi.mock("@/shared/lib/tiles-enabled", async (original) => ({
  ...(await original<typeof import("@/shared/lib/tiles-enabled")>()),
  tilesEnabled: async () => h.tiles,
}));
vi.mock("@/features/dashboard/lib/prefs-client", async (original) => ({
  ...(await original<typeof import("@/features/dashboard/lib/prefs-client")>()),
  readPrefsState: async () => {
    if (h.settings === "fail") throw new Error("no settings");
    return { viewer: { settings: h.settings } };
  },
}));

// The team views, the panels and the tile host stand in as boxes, so a snapshot is the window's
// layout alone.
vi.mock("@/features/viewer/views/team-workspace-view", () => ({
  TeamWorkspaceView: ({ teamKey, viewer = true }: { teamKey: string; viewer?: boolean }) => (
    <div data-team-view={teamKey} data-viewer={String(viewer)} />
  ),
}));
vi.mock("@/features/viewer/components/workspace-terminal-panels", () => ({
  WorkspaceTerminalPanels: ({ teamKey }: { teamKey: string }) => (
    <div data-testid="cli-panels" data-team={teamKey} />
  ),
  WorkspaceInitOverlay: () => null,
}));
vi.mock("@/features/shell/components/tile-host-mount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/shell/components/tile-host-mount")>()),
  TileHostMount: () => <div data-tile-host-mount="" />,
  TiledTerminalReconcile: () => null,
  WorkspaceTileCloseRule: () => null,
}));

import { Workbench } from "./workbench";

const A = `${MOCK_ORG_SLUG}:default`;

type Cell = {
  name: string;
  tiles: boolean;
  settings: Record<string, unknown> | "fail";
  channel?: string;
};

/** The cells that must draw today's window. */
const OFF: Cell[] = [
  {
    name: "tiles off",
    tiles: false,
    settings: { tilesBottomSlot: true, tilesMainWorkspace: true },
  },
  {
    name: "the bottom slot off",
    tiles: true,
    settings: { tilesBottomSlot: false, tilesMainWorkspace: true },
  },
  {
    name: "saved false",
    tiles: true,
    settings: { tilesBottomSlot: true, tilesMainWorkspace: false },
    channel: "internal",
  },
  { name: "unset in beta", tiles: true, settings: { tilesBottomSlot: true }, channel: "beta" },
  { name: "unset in stable", tiles: true, settings: { tilesBottomSlot: true }, channel: "stable" },
  { name: "unset with no channel", tiles: true, settings: { tilesBottomSlot: true } },
  { name: "a failed read", tiles: true, settings: "fail", channel: "internal" },
];

/** The cells that draw main's slot. */
const ON: Cell[] = [
  {
    name: "saved true",
    tiles: true,
    settings: { tilesBottomSlot: true, tilesMainWorkspace: true },
  },
  {
    name: "unset in internal",
    tiles: true,
    settings: { tilesBottomSlot: true },
    channel: "internal",
  },
];

async function boot(cell: Cell) {
  h.tiles = cell.tiles;
  h.settings = cell.settings;
  window.__CODESENSE_CHANNEL__ = cell.channel;
  const view = render(
    <TooltipProvider>
      <Workbench />
    </TooltipProvider>,
  );
  // The boot reads settle: the flag, the bottom slot's and main's settings, then the mirror.
  for (let i = 0; i < 5; i++) await act(async () => {});
  return view;
}

const q = (selector: string) => document.querySelector<HTMLElement>(selector);

beforeEach(() => {
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  installMockBackend();
  useOrgStore.setState({ activeOrgSlug: MOCK_ORG_SLUG, activeTeamName: "default" });
  useViewerStore.setState({
    openedTeams: [A],
    rightPaneOpen: false,
    layoutMode: "shared",
    terminalVisible: true,
    workspaceTraySeenCoachmark: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
  resetTileKeysForTests();
  resetTilesBottomSlotForTests();
  resetTilesMainWorkspaceForTests();
  delete window.__CODESENSE_CHANNEL__;
  for (const kind of ["mainSlot", "bottomSlot", "tiles"] as const)
    useViewerStore.getState().applyLayout({ kind, on: false });
  useViewerStore.setState({ openedTeams: [], layoutMode: null });
  useOrgStore.setState({ activeOrgSlug: null, activeTeamName: null });
  delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe("Workbench: main's slot flag", () => {
  it.each(OFF)("$name: the window as it was", async (cell) => {
    const { container } = await boot(cell);
    expect(q("[data-workspace-slot='main']")).toBeNull();
    expect(container.innerHTML).toMatchSnapshot();
  });

  it.each(ON)(
    "$name: main's slot beside the nav, with no viewer, divider or full screen",
    async (cell) => {
      await boot(cell);
      const main = q("[data-workspace-slot='main']")!;
      expect(main).not.toBeNull();
      expect(q("[data-testid='workbench-viewer-region']")!.contains(main)).toBe(true);
      expect(main.contains(q("[data-tile-host-mount]"))).toBe(true);
      expect(q(`[data-team-view='${A}']`)).toHaveAttribute("data-viewer", "false");
      // The bottom's edge only resizes: no collapse toggle, as the split divider has.
      expect(q("[data-testid='terminal-drag-handle']")).not.toHaveAttribute("aria-expanded");
      expect(q("[data-testid='cli-chrome-console-toggle']")).toBeNull();
    },
  );
});
