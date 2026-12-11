// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const grant = vi.fn();
const open = vi.fn((_team: string, _path: string) => true);
let team = "acme:alpha";

vi.mock("@/tauri/commands", () => ({ grantPersonOpen: (p: string) => grant(p) }));
vi.mock("./tile-key-actions", () => ({ openFileInTiles: (t: string, p: string) => open(t, p) }));
vi.mock("@/shared/lib/team-key", () => ({
  NO_TEAM_SENTINEL: "_no_team:_none",
  getActiveTeamKey: () => team,
}));

const { useViewerStore } = await import("@/shared/stores/viewer-store");
const { openPersonFile } = await import("./open-person-file");

beforeEach(() => {
  team = "acme:alpha";
  useViewerStore.setState({ openedViewerPaths: {} });
});
afterEach(() => vi.clearAllMocks());

it("lets the app read the file, records it in Recent and opens it where it resolves", async () => {
  grant.mockResolvedValue("/private/tmp/report.pdf");
  expect(await openPersonFile("/tmp/report.pdf")).toBe(true);
  expect(grant).toHaveBeenCalledWith("/tmp/report.pdf");
  expect(open).toHaveBeenCalledWith("acme:alpha", "/private/tmp/report.pdf");
  expect(useViewerStore.getState().openedViewerPaths["acme:alpha"]).toContain(
    "/private/tmp/report.pdf",
  );
});

it("opens nothing when the file can't be read", async () => {
  grant.mockRejectedValue("not a file: /tmp");
  expect(await openPersonFile("/tmp")).toBe(false);
  expect(open).not.toHaveBeenCalled();
});

it("opens nothing with no team to open it in", async () => {
  team = "_no_team:_none";
  expect(await openPersonFile("/tmp/report.pdf")).toBe(false);
  expect(grant).not.toHaveBeenCalled();
});
