// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { buildOps } from "@/shared/stores/layout-store-client";
import { applyKitOp, KIT_OP_FAILED } from "@/shared/tiling/apply-kit-op";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";

import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import {
  applyStoredAgentTileView,
  chooseAgentTileView,
  resetAgentTileViewsForTests,
} from "../stores/agent-tile-view";

import {
  builtInStoryArrangement,
  openStoryWorkspace,
  placeStoryArrangement,
  storyArrangementTarget,
  storyLead,
  storyLeadKey,
  storyPageKey,
  withoutLeaves,
  type StoryWorkspaceDeps,
} from "./story-workspace";
import { handleOf, sampleDayRows } from "./story-workspace.test-util";

const TEAM = "acme:delivery";
const LEAD_431 = "agent:acme:delivery/story-431";

function harness(over: Partial<StoryWorkspaceDeps> = {}) {
  const trees = new Map<string, MosaicNode | null>();
  const workspaces = new Map<string, string>();
  const deps: StoryWorkspaceDeps = {
    resolveTeam: async () => ({ org: "acme", team: "delivery" }),
    ensureOpen: vi.fn(async (_team: string, storyId: string) => {
      if (!workspaces.has(storyId)) workspaces.set(storyId, `ws-${storyId}`);
      return workspaces.get(storyId)!;
    }),
    tree: (teamKey) => trees.get(teamKey) ?? null,
    saved: async () => null,
    sessions: sampleDayRows,
    commit: vi.fn((teamKey: string, tree: MosaicNode) => void trees.set(teamKey, tree)),
    ...over,
  };
  return { deps, trees, workspaces };
}

describe("storyLead", () => {
  it("is the story's session no other session on the story launched", () => {
    expect(storyLead("431", sampleDayRows())?.handle).toBe(handleOf("story-431"));
    expect(storyLeadKey("431", sampleDayRows())).toBe(LEAD_431);
    expect(storyLead("418", sampleDayRows())?.handle).toBe(handleOf("story-418"));
  });

  it("is an ended lead when none is live, and null for a story nobody works on", () => {
    expect(storyLead("434", sampleDayRows())?.state).toBe("exited");
    expect(storyLead("999", sampleDayRows())).toBeNull();
    expect(storyLead("431", null)).toBeNull();
  });
});

describe("arrangements", () => {
  it("lays the story page beside the lead's chat over the content cell", () => {
    const node = builtInStoryArrangement("ws-431", "431", LEAD_431);
    expect(leafWorkspaceIds(node)).toEqual([storyPageKey("431"), LEAD_431, "ws-431"]);
    expect(leafWorkspaceIds(builtInStoryArrangement("ws-431", "431", null))).toEqual([
      storyPageKey("431"),
      "ws-431",
    ]);
  });

  it("drops leaves and keeps sizes summing to 100", () => {
    const root: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [
        { kind: "leaf", id: "a" },
        { kind: "leaf", id: "b" },
        { kind: "leaf", id: "c" },
      ],
      sizes: [20, 30, 50],
    };
    const next = withoutLeaves(root, new Set(["b"]));
    expect(next?.kind === "split" && next.sizes).toEqual([(20 / 70) * 100, (50 / 70) * 100]);
    expect(withoutLeaves(root, new Set(["a", "b"]))).toEqual({ kind: "leaf", id: "c" });
    expect(withoutLeaves(root, new Set(["a", "b", "c"]))).toBeNull();
  });

  it("takes the workspace leaf's place and moves its tiles from elsewhere", () => {
    const root: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [
        { kind: "leaf", id: "other" },
        { kind: "leaf", id: LEAD_431 },
        { kind: "leaf", id: "ws-431" },
      ],
      sizes: [30, 30, 40],
    };
    const next = placeStoryArrangement(
      root,
      "ws-431",
      builtInStoryArrangement("ws-431", "431", LEAD_431),
    );
    const ids = leafWorkspaceIds(next);
    expect(ids).toEqual(["other", storyPageKey("431"), LEAD_431, "ws-431"]);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

/** Whether a split holds a split on its own axis, which the group file's ops can't rebuild. */
function nestsSameAxis(node: MosaicNode): boolean {
  if (node.kind === "leaf") return false;
  return node.children.some(
    (child) => (child.kind === "split" && child.axis === node.axis) || nestsSameAxis(child),
  );
}

/** `tree` rebuilt from nothing by the ops a save sends. */
function rebuilt(tree: MosaicNode): MosaicNode | null | typeof KIT_OP_FAILED {
  let at: MosaicNode | null | typeof KIT_OP_FAILED = null;
  for (const op of buildOps(tree)) {
    at = applyKitOp(at as MosaicNode | null, op);
    if (at === KIT_OP_FAILED) return at;
  }
  return at;
}

describe("placing an arrangement saves as laid out", () => {
  const arrangement = builtInStoryArrangement("ws-431", "431", "agent:acme:delivery/story-431");
  const notes: MosaicNode = { kind: "leaf", id: "notes:scratch" };

  it("folds a row placed in a row into it, so the group file's ops rebuild it", () => {
    const root: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [{ kind: "leaf", id: "ws-431" }, notes],
      sizes: [50, 50],
    };
    const placed = placeStoryArrangement(root, "ws-431", arrangement);
    expect(nestsSameAxis(placed)).toBe(false);
    expect(placed).toMatchObject({ axis: "row", sizes: [20, 30, 50] });
    expect(rebuilt(placed)).toEqual(placed);
  });

  it("folds the arrangement placed beside a tree with no workspace leaf", () => {
    const root: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [notes, { kind: "leaf", id: "inbox:acme" }],
      sizes: [50, 50],
    };
    const placed = placeStoryArrangement(root, "ws-431", arrangement);
    expect(nestsSameAxis(placed)).toBe(false);
    expect(rebuilt(placed)).toEqual(placed);
  });
});

describe("withoutLeaves", () => {
  it("folds a split left on its parent's axis into it", () => {
    const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });
    const root: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [
        leaf("a"),
        {
          kind: "split",
          axis: "column",
          children: [
            leaf("b"),
            { kind: "split", axis: "row", children: [leaf("c"), leaf("d")], sizes: [50, 50] },
          ],
          sizes: [50, 50],
        },
      ],
      sizes: [40, 60],
    };
    const left = withoutLeaves(root, new Set(["b"]))!;
    expect(left).toEqual({
      kind: "split",
      axis: "row",
      children: [leaf("a"), leaf("c"), leaf("d")],
      sizes: [40, 30, 30],
    });
    expect(rebuilt(left)).toEqual(left);
  });
});

describe("openStoryWorkspace", () => {
  it("opens one workspace per story and lays out the built-in arrangement", async () => {
    const { deps, trees } = harness();
    const opened = await openStoryWorkspace("431", deps);
    expect(opened).toEqual({ teamKey: TEAM, workspaceId: "ws-431", laidOut: "built-in" });
    expect(leafWorkspaceIds(trees.get(TEAM) ?? null)).toEqual([
      storyPageKey("431"),
      LEAD_431,
      "ws-431",
    ]);
  });

  it("makes no second workspace or tile on a second open", async () => {
    const { deps, trees, workspaces } = harness();
    await openStoryWorkspace("431", deps);
    const before = trees.get(TEAM);
    const again = await openStoryWorkspace("431", deps);
    expect(again?.laidOut).toBeNull();
    expect(trees.get(TEAM)).toBe(before);
    expect(workspaces.size).toBe(1);
    expect(deps.commit).toHaveBeenCalledTimes(1);
  });

  it("restores the story's saved arrangement from its own group file", async () => {
    const saved: MosaicNode = {
      kind: "split",
      axis: "column",
      children: [
        { kind: "leaf", id: "ws-431" },
        { kind: "leaf", id: storyPageKey("431") },
      ],
      sizes: [70, 30],
    };
    const read = vi.fn(async () => saved);
    const { deps, trees } = harness({ saved: read });
    const opened = await openStoryWorkspace("431", deps);
    expect(read).toHaveBeenCalledWith(storyArrangementTarget(TEAM, "431"));
    expect(opened?.laidOut).toBe("saved");
    expect(trees.get(TEAM)).toEqual(saved);
  });

  it("restores each agent in its saved arrangement on the Chat or CLI it was left on", async () => {
    resetAgentTileViewsForTests();
    const UX_431 = "agent:acme:delivery/ux-431";
    const sessions: Record<string, string> = { [LEAD_431]: "s-lead", [UX_431]: "s-ux" };
    useAgentStateStore.setState({
      processAgentBySession: { "s-lead": "claude", "s-ux": "claude" },
    });
    const saved: MosaicNode = {
      kind: "split",
      axis: "row",
      children: [
        { kind: "leaf", id: storyPageKey("431") },
        { kind: "leaf", id: LEAD_431 },
        { kind: "leaf", id: UX_431 },
        { kind: "leaf", id: "ws-431" },
      ],
      sizes: [25, 25, 25, 25],
    };
    // Left as: the lead on its Chat, ux on its CLI; then the app restarts with no chat state.
    chooseAgentTileView(LEAD_431, sessions[LEAD_431], "chat", "keep");
    chooseAgentTileView(UX_431, sessions[UX_431], "cli", "keep");
    useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
    const { deps, trees } = harness({ saved: async () => saved });
    await openStoryWorkspace("431", deps);
    const restored = leafWorkspaceIds(trees.get(TEAM) ?? null);
    expect(restored).toEqual(leafWorkspaceIds(saved));
    // Each agent tile applies its kept view as it mounts.
    for (const key of [LEAD_431, UX_431]) applyStoredAgentTileView(key, sessions[key]);
    const shown = (key: string) =>
      useAgentInboxRailStore.getState().bySession[sessions[key]]?.shown === true;
    expect(shown(LEAD_431)).toBe(true);
    expect(shown(UX_431)).toBe(false);
    resetAgentTileViewsForTests();
  });

  it("uses the built-in arrangement when the saved one names another workspace", async () => {
    const stale: MosaicNode = { kind: "leaf", id: "ws-gone" };
    const { deps } = harness({ saved: async () => stale });
    expect((await openStoryWorkspace("431", deps))?.laidOut).toBe("built-in");
  });

  it("lays out nothing when the workspace did not open", async () => {
    const { deps } = harness({ ensureOpen: async () => null });
    expect(await openStoryWorkspace("431", deps)).toBeNull();
    expect(deps.commit).not.toHaveBeenCalled();
  });

  it("keeps the arrangement under a key apart from the workspace's terminal grid", () => {
    const target = storyArrangementTarget(TEAM, "431");
    expect(target.kind).toBe("tabGrid");
    expect(target.kind === "tabGrid" && target.workspaceKey).toContain("arrangement:431");
  });
});
