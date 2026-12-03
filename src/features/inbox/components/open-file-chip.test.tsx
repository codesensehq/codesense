// SPDX-License-Identifier: MIT
/**
 * A message's file chip (its attached file, else its open-file click): with tiles on, a file in
 * the team on screen opens in its tiles; else it opens in the viewer as before.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

const calls = vi.hoisted(() => ({
  resolve: vi.fn(),
  open: vi.fn(),
  tiles: vi.fn((..._: unknown[]) => false),
}));
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  bridgeResolveOpenTarget: calls.resolve,
}));
vi.mock("@/shared/lib/open-file-in-team", () => ({ openFileInTeam: calls.open }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (actual) => ({
  ...(await actual<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openFileInTiles: calls.tiles,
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
  useOrgStore.setState({ orgs: [org], activeOrgSlug: "acme", activeTeamName: "core" });
});

describe("a message's file chip", () => {
  it("opens an attached file in the tiles with tiles on", async () => {
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() => expect(calls.tiles).toHaveBeenCalledWith("acme:core", path));
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("opens an open-file click in the tiles with tiles on", async () => {
    calls.tiles.mockReturnValue(true);
    render(<OpenFileChip m={message({ onClick: { type: "open-file", path: "plan.md" } })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() => expect(calls.tiles).toHaveBeenCalledWith("acme:core", path));
    expect(calls.open).not.toHaveBeenCalled();
  });

  it("opens in the viewer as before when the tiles don't take it", async () => {
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() =>
      expect(calls.open).toHaveBeenCalledWith({ org: "acme", team: "core", path }, {}),
    );
    expect(calls.tiles).toHaveBeenCalledWith("acme:core", path);
  });

  it("opens an anchor or another team's file as before", async () => {
    calls.tiles.mockReturnValue(true);
    const { unmount } = render(<OpenFileChip m={message({ primaryFile: "plan.md#goals" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md#goals" }));
    await waitFor(() =>
      expect(calls.open).toHaveBeenCalledWith(
        { org: "acme", team: "core", path },
        { hash: "#goals" },
      ),
    );
    unmount();
    useOrgStore.setState({ activeTeamName: "web" });
    render(<OpenFileChip m={message({ primaryFile: "plan.md" })} />);
    fireEvent.click(screen.getByRole("button", { name: "plan.md" }));
    await waitFor(() => expect(calls.open).toHaveBeenCalledTimes(2));
    expect(calls.tiles).not.toHaveBeenCalled();
  });
});
