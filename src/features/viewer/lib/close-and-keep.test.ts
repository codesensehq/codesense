// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import type { SessionListRow } from "@/tauri/commands";

import {
  agentsClosingEnds,
  closeAndKeep,
  isMergedStage,
  type CloseAndKeepDeps,
} from "./close-and-keep";
import { builtInStoryArrangement, storyArrangementTarget, storyPageKey } from "./story-workspace";
import { handleOf, sampleDayRows } from "./story-workspace.test-util";

const TEAM = "acme:delivery";
const LEAD_431 = "agent:acme:delivery/story-431";

function harness(rows: SessionListRow[] = sampleDayRows()) {
  let root: MosaicNode | null = {
    kind: "split",
    axis: "row",
    children: [{ kind: "leaf", id: "other" }, builtInStoryArrangement("ws-431", "431", LEAD_431)],
    sizes: [30, 70],
  };
  const deps: CloseAndKeepDeps = {
    tree: () => root,
    commit: vi.fn((_team: string, next: MosaicNode | null) => void (root = next)),
    saveArrangement: vi.fn(),
    closeWorkspace: vi.fn(),
    sessions: () => rows,
    endSession: vi.fn(async () => {}),
  };
  return { deps, tree: () => root };
}

/** The sample day with story 431's working agents finished. */
const quiet431 = () =>
  sampleDayRows().map((row) =>
    row.story === "431" && row.state === "running" ? { ...row, state: "idle" as const } : row,
  );

describe("closeAndKeep before merge", () => {
  it("ends no session and keeps the workspace's terminals", async () => {
    const { deps, tree } = harness();
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps);
    expect(result).toEqual({ closed: true, ended: [] });
    expect(deps.endSession).not.toHaveBeenCalled();
    expect(deps.closeWorkspace).toHaveBeenCalledWith(TEAM, "ws-431", { killTerminals: false });
    expect(leafWorkspaceIds(tree())).toEqual(["other"]);
  });

  it("saves the story's tiles as its arrangement in the story's group file", async () => {
    const { deps } = harness();
    await closeAndKeep(TEAM, "ws-431", "431", deps);
    expect(deps.saveArrangement).toHaveBeenCalledWith(
      storyArrangementTarget(TEAM, "431"),
      builtInStoryArrangement("ws-431", "431", LEAD_431),
    );
  });
});

describe("closeAndKeep once merged", () => {
  it("refuses while an agent is working, naming it, and closes nothing", async () => {
    const { deps, tree } = harness();
    const before = tree();
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps, { merged: true });
    expect(result).toMatchObject({ closed: false, reason: "busyAgent" });
    expect(
      result.closed === false && result.reason === "busyAgent" && result.busy.map((b) => b.name),
    ).toEqual(["431 story lead", "ux", "design", "architect"]);
    expect(tree()).toBe(before);
    expect(deps.endSession).not.toHaveBeenCalled();
    expect(deps.closeWorkspace).not.toHaveBeenCalled();
  });

  it("ends the story's live agents and the workspace's terminals", async () => {
    const { deps } = harness(quiet431());
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps, { merged: true });
    const ended = ["story-431", "ux-431", "design-431", "architect-431"].map(handleOf);
    expect(result).toEqual({ closed: true, ended });
    expect(deps.closeWorkspace).toHaveBeenCalledWith(TEAM, "ws-431", { killTerminals: true });
  });

  it("ends a working agent when asked to", async () => {
    const { deps } = harness();
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps, {
      merged: true,
      endBusy: true,
    });
    expect(result.closed && result.ended).toContain(handleOf("story-431"));
  });
});

describe("closeAndKeep once merged, when it can't end everything", () => {
  it("refuses while the session list is unloaded and touches nothing", async () => {
    const { deps, tree } = harness();
    deps.sessions = () => null;
    const before = tree();
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps, { merged: true });
    expect(result).toEqual({ closed: false, reason: "sessionsUnknown" });
    expect(deps.closeWorkspace).not.toHaveBeenCalled();
    expect(deps.endSession).not.toHaveBeenCalled();
    expect(deps.saveArrangement).not.toHaveBeenCalled();
    expect(tree()).toBe(before);
  });

  it("closes before merge with the session list unloaded, ending nothing", async () => {
    const { deps } = harness();
    deps.sessions = () => null;
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps);
    expect(result).toEqual({ closed: true, ended: [] });
    expect(deps.closeWorkspace).toHaveBeenCalledWith(TEAM, "ws-431", { killTerminals: false });
  });

  it("reports an agent that would not end and leaves the workspace open as it was", async () => {
    const { deps, tree } = harness(quiet431());
    const rows = agentsClosingEnds("431", quiet431());
    const live = rows.map((row) => row.handle);
    expect(live.length).toBeGreaterThan(1);
    deps.endSession = vi.fn(async (handle: string) => {
      if (handle === live[0]) throw new Error("pty gone");
    });
    const before = tree();
    const result = await closeAndKeep(TEAM, "ws-431", "431", deps, { merged: true });
    expect(result).toEqual({
      closed: false,
      reason: "notEnded",
      ended: live.slice(1),
      failed: [{ handle: live[0], name: rows[0].displayName, error: "Error: pty gone" }],
    });
    expect(deps.closeWorkspace).not.toHaveBeenCalled();
    expect(deps.commit).not.toHaveBeenCalled();
    expect(deps.saveArrangement).not.toHaveBeenCalled();
    expect(tree()).toBe(before);
  });
});

describe("helpers", () => {
  it("ends only the story's live sessions", () => {
    const handles = agentsClosingEnds("418", sampleDayRows()).map((r) => r.handle);
    expect(handles).toEqual([handleOf("story-418")]);
  });

  it("reads merged from the story's stage", () => {
    expect(isMergedStage("done")).toBe(true);
    expect(isMergedStage(" Merged ")).toBe(true);
    expect(isMergedStage("in-progress")).toBe(false);
    expect(isMergedStage(null)).toBe(false);
  });

  it("keeps the story page in the saved arrangement", async () => {
    const { deps } = harness();
    await closeAndKeep(TEAM, "ws-431", "431", deps);
    const saved = vi.mocked(deps.saveArrangement).mock.calls[0][1];
    expect(leafWorkspaceIds(saved)).toContain(storyPageKey("431"));
  });
});
