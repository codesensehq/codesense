// SPDX-License-Identifier: MIT
/**
 * A message's file chip (its attached file, else its open-file click): with tiles on, the file
 * opens in the tiles on screen, an anchor and another team's file too; else it opens in the viewer
 * as before.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { closeQuickView, quickViewTarget } from "@/features/viewer/lib/quick-view-store";
import { fileTileKeyOf } from "@/features/viewer/lib/tile-key-actions";
import { resetTilesEnabledForTests } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { Org } from "@/shared/types/domain";

const calls = vi.hoisted(() => ({
  resolve: vi.fn(),
  open: vi.fn(),
  tiles: vi.fn((..._: unknown[]) => false),
  key: vi.fn((..._: unknown[]) => false),
  tilesOn: false,
  send: vi.fn(),
}));
vi.mock("@/shared/lib/send-to-terminal", () => ({ sendTextToTerminal: calls.send }));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  bridgeResolveOpenTarget: calls.resolve,
  getTilesEnabled: async () => calls.tilesOn,
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: calls.tiles,
  openKeyInTiles: calls.key,
}));

import type { ConversationMessage } from "../api";
import { OpenFileChip } from "./primitives";

const org: Org = {
  slug: "acme",
  display_name: "Acme",
  created_at: "",
  remote_url: null,
  config_flags: {},
  people: [],
  org_root: "/orgs/acme",
  teams: [
    { name: "core", source_repos: [] },
    { name: "web", source_repos: [] },
  ],
};
const path = "/orgs/acme/core/content/plan.md";
const message = (m: Partial<ConversationMessage>) =>
  ({ team: { org: "acme", team: "core" }, ...m }) as ConversationMessage;

beforeEach(() => {
  calls.resolve.mockReset().mockImplementation(async (_page: string, p: string) => {
    if (p.includes("#")) throw new Error("refused: File not found: " + p);
    return { org: "acme", team: "core", path };
  });
  calls.open.mockReset();
  calls.tiles.mockReset().mockReturnValue(false);
  calls.key.mockReset().mockReturnValue(false);
  calls.tilesOn = false;
  calls.send.mockReset();
  resetTilesEnabledForTests();
  closeQuickView();
  useViewerStore.setState({ fileHashRequests: {} });
  useOrgStore.setState({ orgs: [org], activeOrgSlug: "acme", activeTeamName: "core" });
});

describe("a message's file chip", () => {
  it("opens an attached file in the tiles with tiles on", async () => {
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() =>
      expect(calls.tiles).toHaveBeenCalledWith("acme:core", path, undefined, {
        preview: true,
        focus: true,
      }),
    );
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("opens an open-file click in the tiles with tiles on", async () => {
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ onClick: { type: "open-file", path: "plan.md" } })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() =>
      expect(calls.tiles).toHaveBeenCalledWith("acme:core", path, undefined, {
        preview: true,
        focus: true,
      }),
    );
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("opens in the viewer as before when the tiles don't take it", async () => {
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() =>
      expect(calls.open).toHaveBeenCalledWith({ org: "acme", team: "core", path }, {}),
    );
    expect(calls.tiles).toHaveBeenCalledWith("acme:core", path, undefined, {
      preview: true,
      focus: true,
    });
  });

  it("opens an anchor in the tiles, asking its tile to scroll to it", async () => {
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ primaryFile: "plan.md#goals" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md#goals" }));
    await waitFor(() =>
      expect(useViewerStore.getState().fileHashRequests["acme:core"]).toEqual({
        path,
        hash: "#goals",
      }),
    );
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("opens another team's file in the tiles on screen, as that team's file", async () => {
    calls.key.mockReturnValue(true);
    useOrgStore.setState({ activeTeamName: "web" });
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    const key = fileTileKeyOf("acme:core", path);
    expect(key).toMatch(/^doc:/);
    await waitFor(() => expect(calls.key).toHaveBeenCalledWith("acme:web", key, { preview: true }));
    expect(calls.tiles).not.toHaveBeenCalled();
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("peeks at the file in the quick view with tiles on, opening nothing", async () => {
    calls.tilesOn = true;
    render(<OpenFileChip m={message({ primaryFile: "plan.md#goals" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md#goals" }));
    await waitFor(() =>
      expect(quickViewTarget()).toEqual({
        kind: "file",
        org: "acme",
        team: "core",
        path,
        hash: "#goals",
      }),
    );
    expect(calls.tiles).not.toHaveBeenCalled();
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("opens the file as a kept tile at once on ⌘-click, with no peek", async () => {
    calls.tilesOn = true;
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }), { metaKey: true });
    await waitFor(() =>
      expect(calls.tiles).toHaveBeenCalledWith("acme:core", path, undefined, {
        preview: false,
        focus: true,
      }),
    );
    expect(quickViewTarget()).toBeNull();
  });

  it("goes to the file on ↵, as a double click does", async () => {
    calls.tilesOn = true;
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.keyDown(screen.getByRole("button", { name: "plan.md" }), { key: "Enter" });
    await waitFor(() =>
      expect(calls.tiles).toHaveBeenCalledWith("acme:core", path, undefined, {
        preview: false,
        focus: true,
      }),
    );
  });

  it("puts the file's path in the active session on ⌥-click, opening nothing", async () => {
    calls.tilesOn = true;
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }), { altKey: true });
    await waitFor(() => expect(calls.send).toHaveBeenCalledWith(path));
    expect(calls.tiles).not.toHaveBeenCalled();
    expect(quickViewTarget()).toBeNull();
  });
});
