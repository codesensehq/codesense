// SPDX-License-Identifier: MIT
/**
 * A page's openFile (an HTML dashboard's open-file, the Inbox pane's attachment chip and its
 * Open): with tiles on, a file in the team on screen opens in its tiles, keyboard focus staying on
 * the page; else it opens in the viewer as before.
 */
import { beforeEach, expect, it, vi } from "vitest";
import { frameFixture } from "../../../../tests/support/fixtures/frame";
const calls = vi.hoisted(() => ({
  surface: vi.fn(),
  open: vi.fn(),
  tiles: vi.fn((..._: unknown[]) => false),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  fileSurfaceCall: calls.surface,
  loadAppState: vi.fn(async () => "{}"),
  saveAppState: vi.fn(async () => {}),
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: calls.tiles,
}));
import { HTML_BRIDGE_ALLOWLIST as bridge } from "./html-bridge";
import { useOrgStore } from "@/shared/stores/org-store";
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
});
it("opens a file in the tiles with tiles on, as a preview, leaving focus on the page", async () => {
  calls.tiles.mockReturnValue(true);
  expect(await bridge.openFile({ path }, { frame })).toEqual({ ...team, path });
  expect(calls.tiles).toHaveBeenCalledWith(teamKey, path, undefined, {
    preview: true,
    focus: false,
  });
  expect(calls.open).not.toHaveBeenCalled();
});
it("opens a new tab in the tiles to keep", async () => {
  calls.tiles.mockReturnValue(true);
  await bridge.openFile({ path, newTab: true }, { frame });
  expect(calls.tiles).toHaveBeenCalledWith(teamKey, path, undefined, {
    preview: false,
    focus: false,
  });
  expect(calls.open).not.toHaveBeenCalled();
});
it("opens in the viewer as before when the tiles don't take it", async () => {
  await bridge.openFile({ path }, { frame });
  expect(calls.tiles).toHaveBeenCalled();
  expect(calls.open).toHaveBeenCalledWith({ ...team, path }, expect.anything());
});
it("opens an anchor in the viewer, where it can scroll to it", async () => {
  calls.tiles.mockReturnValue(true);
  await bridge.openFile({ path: `${path}#goals` }, { frame });
  expect(calls.tiles).not.toHaveBeenCalled();
  expect(calls.open).toHaveBeenCalledWith(
    { ...team, path },
    expect.objectContaining({ hash: "#goals" }),
  );
});
it("opens another team's file as before, switching to it", async () => {
  calls.tiles.mockReturnValue(true);
  useOrgStore.setState({ activeTeamName: "web" });
  await bridge.openFile({ path }, { frame });
  expect(calls.tiles).not.toHaveBeenCalled();
  expect(calls.open).toHaveBeenCalledWith({ ...team, path }, expect.anything());
});
