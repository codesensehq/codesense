// SPDX-License-Identifier: MIT
/** The story-workspace step of Go to ‹sender›. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => ({ on: true }));
const tiles = vi.hoisted(() => ({ shown: new Set<string>(), open: vi.fn(() => true) }));
const ws = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => flag.on }));
vi.mock("@/shared/lib/team-key", async (orig) => ({
  ...(await orig<typeof import("@/shared/lib/team-key")>()),
  getActiveTeamKey: () => "acme:other",
}));
vi.mock("./tile-key-actions", () => ({
  isKeyInTiles: (_team: string, key: string) => tiles.shown.has(key),
  openKeyInTiles: tiles.open,
}));
vi.mock("./story-workspace", async (orig) => ({
  ...(await orig<typeof import("./story-workspace")>()),
  openStoryWorkspace: ws.open,
}));

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";

import { goToSenderInStoryWorkspace } from "./story-workspace-app";
import { handleOf, sampleDayRows } from "./story-workspace.test-util";

const KEY = "agent:acme:delivery/story-431";

beforeEach(() => {
  vi.clearAllMocks();
  flag.on = true;
  tiles.shown = new Set();
  useInboxSessionsStore.setState({ sessions: sampleDayRows() });
  ws.open.mockResolvedValue({
    teamKey: "acme:delivery",
    workspaceId: "ws-431",
    laidOut: "built-in",
  });
});

describe("goToSenderInStoryWorkspace", () => {
  it("opens an off-screen sender's story workspace and focuses its tile", async () => {
    expect(await goToSenderInStoryWorkspace(handleOf("story-431"))).toBe(true);
    expect(ws.open).toHaveBeenCalledWith("431", expect.anything());
    expect(tiles.open).toHaveBeenCalledWith("acme:delivery", KEY);
  });

  it("only focuses a sender whose tile is on screen", async () => {
    tiles.shown.add(KEY);
    expect(await goToSenderInStoryWorkspace(handleOf("story-431"))).toBe(true);
    expect(ws.open).not.toHaveBeenCalled();
    expect(tiles.open).toHaveBeenCalledWith("acme:other", KEY);
  });

  it("leaves a sender with no story to today's target", async () => {
    useInboxSessionsStore.setState({
      sessions: sampleDayRows().map((r) => ({ ...r, story: undefined })),
    });
    expect(await goToSenderInStoryWorkspace(handleOf("sprint-3"))).toBe(false);
    expect(ws.open).not.toHaveBeenCalled();
  });

  it("does nothing with tiles off", async () => {
    flag.on = false;
    expect(await goToSenderInStoryWorkspace(handleOf("story-431"))).toBe(false);
    expect(ws.open).not.toHaveBeenCalled();
    expect(tiles.open).not.toHaveBeenCalled();
  });
});
