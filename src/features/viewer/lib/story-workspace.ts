// SPDX-License-Identifier: MIT
/**
 * A story's one workspace with tiles on: opening a story opens (or focuses) its workspace and lays
 * out its arrangement in the team's tiles, the story page, the story lead's chat and the
 * workspace's own content cell. One workspace per story: a second open lays nothing out again.
 *
 * Where the arrangement lives: on screen it is part of the team's foreground tree (the tree the
 * tile host draws). When the workspace closes and keeps, its part of that tree is saved to the
 * story's own group file ({@link storyArrangementTarget}), and the next open restores it from
 * there; the first open uses the built-in arrangement. Opening never launches an agent: the
 * workspace opens with no shell, and the lead's tile shows the lead's running session or its
 * ended placeholder.
 */
import { buildTeamKey } from "@/shared/lib/team-key";
import { workspaceKey } from "@/shared/lib/workspace-key";
import type { LayoutTarget } from "@/shared/stores/layout-store-client";
import { leafWorkspaceIds, type MosaicNode } from "@/shared/tiling/mosaic-tree";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
import type { SessionListRow } from "@/tauri/commands";

import { agentKeyOfHandle } from "./session-of-agent-key";

/** A story file's `story_id` from its front matter, or null. */
export function storyIdOfMarkdown(text: string): string | null {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  return /^story_id:[ \t]*["']?([^"'\s]+)["']?[ \t]*$/m.exec(front)?.[1] ?? null;
}

/** The story page's tile key. */
export const storyPageKey = (storyId: string) => tileKeyOf({ kind: "story", storyId });

/** The group file a story workspace's arrangement is kept in while it is closed. Its key is the
 *  story's own, apart from the workspace's terminal grid, and no store slice holds it, so nothing
 *  but this file shows it. */
export function storyArrangementTarget(teamKey: string, storyId: string): LayoutTarget {
  return { kind: "tabGrid", workspaceKey: workspaceKey(teamKey, { id: `arrangement:${storyId}` }) };
}

/** The states of a session that has ended or is not known to run. */
const ENDED = new Set<SessionListRow["state"]>(["exited", "offline", "unknown"]);

/**
 * The story's lead: of the sessions working on the story, the one no other session on the story
 * launched, a live one before an ended one. Null when no session works on it.
 */
export function storyLead(
  storyId: string,
  rows: readonly SessionListRow[] | null,
): SessionListRow | null {
  const onStory = (rows ?? []).filter((row) => row.story === storyId);
  const ids = new Set(onStory.flatMap((row) => [row.handle, row.sessionId ?? ""]));
  const tops = onStory.filter((row) => !row.launchedBy || !ids.has(row.launchedBy));
  return tops.find((row) => !ENDED.has(row.state)) ?? tops[0] ?? null;
}

/** The lead's agent tile key, or null for a lead no agent key names (a hand-started shell). */
export function storyLeadKey(storyId: string, rows: readonly SessionListRow[] | null) {
  const lead = storyLead(storyId, rows);
  return lead ? agentKeyOfHandle(lead.handle) : null;
}

const leaf = (id: string): MosaicNode => ({ kind: "leaf", id });

/**
 * The built-in arrangement: the story page on the left, and on the right the lead's chat over the
 * workspace's content cell. With no lead, the story page beside the content cell.
 */
export function builtInStoryArrangement(
  workspaceId: string,
  storyId: string,
  leadKey: string | null,
): MosaicNode {
  const right: MosaicNode = leadKey
    ? {
        kind: "split",
        axis: "column",
        children: [leaf(leadKey), leaf(workspaceId)],
        sizes: [60, 40],
      }
    : leaf(workspaceId);
  return {
    kind: "split",
    axis: "row",
    children: [leaf(storyPageKey(storyId)), right],
    sizes: [40, 60],
  };
}

/** `root` with every leaf in `drop` taken out, collapsing a split left with one child. */
export function withoutLeaves(
  root: MosaicNode | null,
  drop: ReadonlySet<string>,
): MosaicNode | null {
  if (!root) return null;
  if (root.kind === "leaf") return drop.has(root.id) ? null : root;
  const kept: { node: MosaicNode; size: number }[] = [];
  root.children.forEach((child, i) => {
    const node = withoutLeaves(child, drop);
    if (node) kept.push({ node, size: root.sizes[i] ?? 0 });
  });
  if (kept.length === 0) return null;
  if (kept.length === 1) return kept[0].node;
  const total = kept.reduce((sum, k) => sum + k.size, 0);
  return {
    kind: "split",
    axis: root.axis,
    children: kept.map((k) => k.node),
    sizes: kept.map((k) => (total > 0 ? (k.size / total) * 100 : 100 / kept.length)),
  };
}

/** `root` with leaf `id` replaced by `node`, or null when `root` holds no such leaf. */
function graft(root: MosaicNode, id: string, node: MosaicNode): MosaicNode | null {
  if (root.kind === "leaf") return root.id === id ? node : null;
  for (let i = 0; i < root.children.length; i++) {
    const next = graft(root.children[i], id, node);
    if (next) return { ...root, children: root.children.map((c, j) => (j === i ? next : c)) };
  }
  return null;
}

/**
 * The team's tree with `arrangement` laid out in the workspace's place: any of its tiles already
 * elsewhere move into it, and it takes the workspace leaf's region (or the whole tree beside what
 * is there, when the tree holds no workspace leaf).
 */
export function placeStoryArrangement(
  root: MosaicNode | null,
  workspaceId: string,
  arrangement: MosaicNode,
): MosaicNode {
  const moved = new Set(leafWorkspaceIds(arrangement).filter((id) => id !== workspaceId));
  const rest = withoutLeaves(root, moved);
  if (!rest) return arrangement;
  const grafted = graft(rest, workspaceId, arrangement);
  if (grafted) return grafted;
  return { kind: "split", axis: "row", children: [rest, arrangement], sizes: [50, 50] };
}

/** What opening a story workspace needs from the app. */
export interface StoryWorkspaceDeps {
  /** The story's team (`resolveStoryPath`). */
  resolveTeam: (storyId: string) => Promise<{ org: string; team: string }>;
  /** Opens or focuses the story's workspace without launching anything; its id, or null. */
  ensureOpen: (teamKey: string, storyId: string) => Promise<string | null>;
  /** The tree the team's tiles show now. */
  tree: (teamKey: string) => MosaicNode | null;
  /** The arrangement the story's group file keeps, or null with none. */
  saved: (target: LayoutTarget) => Promise<MosaicNode | null>;
  /** The session list, for the story's lead. */
  sessions: () => readonly SessionListRow[] | null;
  /** Shows `tree` in the team's tiles and saves it. */
  commit: (teamKey: string, tree: MosaicNode) => void;
}

/** What an open did: the workspace, and whether it laid out an arrangement. */
export interface StoryWorkspaceOpen {
  teamKey: string;
  workspaceId: string;
  laidOut: "saved" | "built-in" | null;
}

/**
 * Opens story `storyId`'s one workspace and lays out its arrangement: the saved one when the story
 * kept one, else the built-in. A workspace already showing its story page lays out nothing, so a
 * second open makes no second workspace or tile. Null when the workspace did not open.
 */
export async function openStoryWorkspace(
  storyId: string,
  deps: StoryWorkspaceDeps,
): Promise<StoryWorkspaceOpen | null> {
  const { org, team } = await deps.resolveTeam(storyId);
  const teamKey = buildTeamKey(org, team);
  const workspaceId = await deps.ensureOpen(teamKey, storyId);
  if (!workspaceId) return null;
  const root = deps.tree(teamKey);
  if (leafWorkspaceIds(root).includes(storyPageKey(storyId))) {
    return { teamKey, workspaceId, laidOut: null };
  }
  const saved = await deps.saved(storyArrangementTarget(teamKey, storyId));
  const fits = saved && leafWorkspaceIds(saved).includes(workspaceId);
  const arrangement = fits
    ? saved
    : builtInStoryArrangement(workspaceId, storyId, storyLeadKey(storyId, deps.sessions()));
  deps.commit(teamKey, placeStoryArrangement(root, workspaceId, arrangement));
  return { teamKey, workspaceId, laidOut: fits ? "saved" : "built-in" };
}
