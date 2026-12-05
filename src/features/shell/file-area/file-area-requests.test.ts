// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from "vitest";

const TEAM = "acme/widgets:default";
const FILE = `doc:${TEAM}/guide.md`;
const hooks = vi.hoisted(() => ({
  open: vi.fn(() => true),
  send: vi.fn(() => true),
  rows: [] as unknown[],
}));

vi.mock("@/shared/lib/team-key", async (original) => ({
  ...(await original<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => TEAM,
}));
vi.mock("./file-area", () => ({ openPageInFileArea: hooks.open }));
vi.mock("./file-area-send", async (original) => ({
  ...(await original<typeof import("./file-area-send")>()),
  sendDestinationsOf: () => hooks.rows,
  sendFileAreaTab: hooks.send,
}));

import { EMPTY_FILE_AREA } from "@/shared/stores/file-area-state";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { handleFileAreaRequest } from "./file-area-requests";

const rows = [
  { label: "Sprint", scope: TEAM, workspaceId: "ws:sprint", group: "main", here: true },
  { label: "Review", scope: TEAM, workspaceId: "ws:review", group: "main", here: false },
];

const withArea = (tabs: string[], active: string | null) =>
  useViewerStore.setState({ fileArea: { ...EMPTY_FILE_AREA, tabs, active } });

beforeEach(() => {
  hooks.open.mockClear().mockReturnValue(true);
  hooks.send.mockClear().mockReturnValue(true);
  hooks.rows = rows;
  withArea([FILE], FILE);
});

describe("tile_open in the file area", () => {
  it("opens a file as the nav does, taking no focus, and says where it is", () => {
    withArea([FILE], FILE);
    expect(handleFileAreaRequest("tile.openInFileArea", { ref: FILE })).toEqual({
      tileKey: FILE,
      placed: "fileArea",
      shown: true,
      tabs: 1,
      hidden: false,
    });
    expect(hooks.open).toHaveBeenCalledWith(TEAM, FILE, false);
  });

  it("says a file a tile on screen holds stays there", () => {
    withArea([], null);
    expect(handleFileAreaRequest("tile.openInFileArea", { ref: FILE })).toMatchObject({
      placed: "tiles",
      shown: false,
    });
  });

  it("takes only a file or an agent, and needs a ref", () => {
    expect(() => handleFileAreaRequest("tile.openInFileArea", {})).toThrow(/ref/);
    expect(() => handleFileAreaRequest("tile.openInFileArea", { ref: "page:settings" })).toThrow(
      /files and agents/,
    );
    expect(hooks.open).not.toHaveBeenCalled();
  });
});

describe("the Send verb", () => {
  it("sends the named tab to a workspace by its name, as the person's Send does", () => {
    expect(handleFileAreaRequest("tile.send", { ref: FILE, workspace: "review" })).toEqual({
      tileKey: FILE,
      workspace: "Review",
      sent: true,
    });
    expect(hooks.send).toHaveBeenCalledWith(TEAM, FILE, rows[1]);
  });

  it("sends the shown tab when no ref is given", () => {
    handleFileAreaRequest("tile.send", { workspace: "Sprint" });
    expect(hooks.send).toHaveBeenCalledWith(TEAM, FILE, rows[0]);
  });

  it("refuses a surface only the area holds with the reason the person sees", () => {
    withArea(["page:settings"], "page:settings");
    expect(() => handleFileAreaRequest("tile.send", { workspace: "Sprint" })).toThrow(
      "Settings apply to the whole app, so they open here only.",
    );
    expect(hooks.send).not.toHaveBeenCalled();
  });

  it("names the choices when no workspace has that name, and refuses a tab the area lacks", () => {
    expect(() => handleFileAreaRequest("tile.send", { workspace: "Nowhere" })).toThrow(
      /Sprint, Review/,
    );
    expect(() =>
      handleFileAreaRequest("tile.send", { ref: `doc:${TEAM}/other.md`, workspace: "Sprint" }),
    ).toThrow(/not a tab of the file area/);
    expect(() => handleFileAreaRequest("tile.send", {})).toThrow(/name of the workspace/);
  });

  it("says when the send found no place", () => {
    hooks.send.mockReturnValue(false);
    expect(() => handleFileAreaRequest("tile.send", { workspace: "Sprint" })).toThrow(
      /could not be sent/,
    );
  });
});
