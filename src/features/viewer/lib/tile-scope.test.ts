// SPDX-License-Identifier: MIT
/**
 * `resolveScope` is the one place a tile scope id is read: a team key is the team's foreground,
 * on its active rail; a workspace key is that workspace's own tree. A workspace scope's three
 * reads (its tree, its group file, the commit through it) have nothing to work on yet.
 */
import "@/test/prefs-state-fixture";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { workspaceKey } from "@/shared/lib/workspace-key";
import { selectScopeTileRoot, useViewerStore } from "@/shared/stores/viewer-store";

import { tilesLandmarkLabel } from "./tiles-landmark-label";
import { readTileKeysFlag, resetTileKeysForTests, tryOpenKeyInTiles } from "./tile-key-actions";
import { resolveScope, targetOfScope, teamOfScope, undoKeyOf } from "./tile-scope";

const TEAM = "acme:default";
const ws = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: "generic" as const,
  cwd: `/${id}`,
  status: "ready" as const,
  ...extra,
});
const story = ws("story-file", { kind: "story", storyId: "DEMO-1" });

beforeEach(() => {
  useViewerStore.setState({
    workspaces: { [TEAM]: [ws("w1"), story] },
    trayMode: {},
    selectedEpicDirName: {},
  } as never);
});

const state = () => useViewerStore.getState();

describe("resolveScope", () => {
  it("a team key is the team's foreground, flat with no rail", () => {
    expect(resolveScope(state(), TEAM)).toEqual({
      id: TEAM,
      kind: "team",
      teamKey: TEAM,
      railKey: null,
      workspaceId: null,
    });
  });

  it("a team key in grouped mode is on its active rail", () => {
    useViewerStore.setState({
      trayMode: { [TEAM]: "grouped" },
      selectedEpicDirName: { [TEAM]: "epic-a" },
    } as never);
    expect(resolveScope(state(), TEAM)?.railKey).toBe("epic-a");
  });

  it("a workspace key is that workspace, found by the key it mints (a story's by its story id)", () => {
    const id = workspaceKey(TEAM, story);
    expect(id).toBe(`${TEAM}|DEMO-1`);
    expect(resolveScope(state(), id)).toEqual({
      id,
      kind: "workspace",
      teamKey: TEAM,
      railKey: null,
      workspaceId: "story-file",
    });
    expect(resolveScope(state(), workspaceKey(TEAM, ws("w1")))?.workspaceId).toBe("w1");
  });

  it("an id that names no scope is null: empty, malformed, or a workspace the team doesn't have", () => {
    expect(resolveScope(state(), "")).toBeNull();
    expect(resolveScope(state(), "|w1")).toBeNull();
    expect(resolveScope(state(), `${TEAM}|`)).toBeNull();
    expect(resolveScope(state(), `${TEAM}|gone`)).toBeNull();
  });

  it("a workspace scope's host is named for its own workspace", () => {
    const named = ws("w2", { cwd: "/src/review" });
    useViewerStore.setState({ workspaces: { [TEAM]: [ws("w1"), named] } } as never);
    expect(tilesLandmarkLabel(state(), workspaceKey(TEAM, named))).toBe("Workspace: review");
    expect(tilesLandmarkLabel(state(), `${TEAM}|gone`)).toBe("Workspace");
  });

  it("teamOfScope is the team either way", () => {
    expect(teamOfScope(TEAM)).toBe(TEAM);
    expect(teamOfScope(workspaceKey(TEAM, ws("w1")))).toBe(TEAM);
  });
});

describe("targetOfScope and undoKeyOf", () => {
  it("a team's group file is its foreground's, on its rail", () => {
    expect(targetOfScope(state(), TEAM)).toEqual({
      kind: "foreground",
      teamKey: TEAM,
      railKey: null,
    });
    useViewerStore.setState({
      trayMode: { [TEAM]: "grouped" },
      selectedEpicDirName: { [TEAM]: "epic-a" },
    } as never);
    expect(targetOfScope(state(), TEAM)).toEqual({
      kind: "foreground",
      teamKey: TEAM,
      railKey: "epic-a",
    });
  });

  it("undo keeps a team's steps by its foreground and rail, a workspace's by its own key", () => {
    expect(undoKeyOf(state(), TEAM)).toBe(`foreground:${TEAM}`);
    useViewerStore.setState({
      trayMode: { [TEAM]: "grouped" },
      selectedEpicDirName: { [TEAM]: "epic-a" },
    } as never);
    expect(undoKeyOf(state(), TEAM)).toBe(`foreground:${TEAM}:epic-a`);
    const id = workspaceKey(TEAM, ws("w1"));
    expect(undoKeyOf(state(), id)).toBe(`workspace:${id}`);
  });
});

describe("a workspace scope, which nothing draws yet", () => {
  const id = () => workspaceKey(TEAM, ws("w1"));

  it("has no tree", () => {
    expect(selectScopeTileRoot(state(), id())).toBeNull();
  });

  it("has no group file", () => {
    expect(() => targetOfScope(state(), id())).toThrow("a workspace scope has no tree to save yet");
  });

  it("takes no commit: an open into it stops at its group file", async () => {
    resetTileKeysForTests();
    expect(await readTileKeysFlag()).toBe(true);
    expect(() => tryOpenKeyInTiles(id(), "doc:acme/default/a.md", { empty: true })).toThrow(
      "a workspace scope has no tree to save yet",
    );
    // The team's own scope takes the same open.
    useViewerStore.setState({ foregroundLayout: {}, activeWorkspace: { [TEAM]: "w1" } } as never);
    expect(tryOpenKeyInTiles(TEAM, "doc:acme/default/a.md", { empty: true, focus: false })).toBe(
      "opened",
    );
  });
});
