// SPDX-License-Identifier: MIT
/**
 * A page's openFile (an HTML dashboard's open-file, the Inbox pane's attachment chip and its
 * Open): with tiles on, the file opens in the tiles on screen and takes keyboard focus, an anchor
 * and another team's file too; else it opens in the viewer as before.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { frameFixture } from "../../../../tests/support/fixtures/frame";
const calls = vi.hoisted(() => ({
  surface: vi.fn(),
  open: vi.fn(),
  tiles: vi.fn((..._: unknown[]) => false),
  key: vi.fn((..._: unknown[]) => false),
  tilesOn: false,
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  fileSurfaceCall: calls.surface,
  loadAppState: vi.fn(async () => "{}"),
  saveAppState: vi.fn(async () => {}),
  getTilesEnabled: async () => calls.tilesOn,
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: calls.tiles,
  openKeyInTiles: calls.key,
  fileTileKeyOf: (teamKey: string, path: string) => `doc:${teamKey}:${path}`,
}));
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { closeQuickView, peekFile, quickViewTarget } from "@/features/viewer/lib/quick-view-store";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
const team = { org: "acme/api", team: "dev" };
const teamKey = "acme/api:dev";
const path = "/ctx/a/docs/plan.md";
const frame = frameFixture({
  documentPath: "/pane.html",
  contentRoot: "/ctx/a",
  slot: "file-nav",
  builtinTeam: team,
});
beforeEach(() => {
  vi.resetAllMocks();
  calls.tiles.mockReturnValue(false);
  calls.surface.mockImplementation(async (_operation, args) => {
    if (String(args.path).includes("#")) throw new Error("refused: File not found: " + args.path);
    return { ...team, path: String(args.path) };
  });
  useOrgStore.setState({ activeOrgSlug: team.org, activeTeamName: team.team });
  useViewerStore.setState({ fileHashRequests: {} });
  calls.tilesOn = false;
  resetTilesEnabledForTests();
  closeQuickView();
});
it("opens a file in the tiles with tiles on, as a preview, taking focus", async () => {
  calls.tiles.mockReturnValue(true);
  expect(await bridge.openFile({ path }, { frame })).toEqual({ ...team, path });
  expect(calls.tiles).toHaveBeenCalledWith(teamKey, path, undefined, {
    preview: true,
    focus: true,
  });
  expect(calls.open).not.toHaveBeenCalled();
});
it("opens a new tab in the tiles to keep", async () => {
  calls.tiles.mockReturnValue(true);
  await bridge.openFile({ path, newTab: true }, { frame });
  expect(calls.tiles).toHaveBeenCalledWith(teamKey, path, undefined, {
    preview: false,
    focus: true,
  });
  expect(calls.open).not.toHaveBeenCalled();
});
it("opens in the viewer as before when the tiles don't take it", async () => {
  await bridge.openFile({ path }, { frame });
  expect(calls.tiles).toHaveBeenCalled();
  expect(calls.open).toHaveBeenCalledWith({ ...team, path }, expect.anything());
});
it("opens an anchor in the tiles, asking its tile to scroll to it", async () => {
  calls.tiles.mockReturnValue(true);
  await bridge.openFile({ path: `${path}#goals` }, { frame });
  expect(calls.tiles).toHaveBeenCalledWith(teamKey, path, undefined, {
    preview: true,
    focus: true,
  });
  expect(calls.open).not.toHaveBeenCalled();
  expect(useViewerStore.getState().fileHashRequests[teamKey]).toEqual({ path, hash: "#goals" });
});
it("opens another team's file in the tiles on screen, as that team's file", async () => {
  calls.key.mockReturnValue(true);
  useOrgStore.setState({ activeTeamName: "web" });
  await bridge.openFile({ path }, { frame });
  expect(calls.tiles).not.toHaveBeenCalled();
  expect(calls.key).toHaveBeenCalledWith("acme/api:web", `doc:${teamKey}:${path}`, {
    preview: true,
  });
  expect(calls.open).not.toHaveBeenCalled();
});
it("peeks at a file in the quick view with tiles on, opening nothing", async () => {
  calls.tilesOn = true;
  expect(await bridge.openFile({ path: `${path}#goals`, peek: true }, { frame })).toEqual({
    ...team,
    path,
  });
  expect(quickViewTarget()).toEqual({ kind: "file", ...team, path, hash: "#goals" });
  expect(calls.tiles).not.toHaveBeenCalled();
  expect(calls.open).not.toHaveBeenCalled();
});
it("opens a peek as before with tiles off, where there is no tile to open it into", async () => {
  await bridge.openFile({ path, peek: true }, { frame });
  expect(quickViewTarget()).toBeNull();
  expect(calls.open).toHaveBeenCalledWith({ ...team, path }, expect.anything());
});
it("closes the peek of a file it opens as a tile, so no second surface shows it", async () => {
  calls.tiles.mockReturnValue(true);
  peekFile({ ...team, path });
  await bridge.openFile({ path, preview: false }, { frame });
  expect(quickViewTarget()).toBeNull();
});
