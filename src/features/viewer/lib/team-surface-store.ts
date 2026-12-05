// SPDX-License-Identifier: MIT
import { create } from "zustand";

import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";

/**
 * Each team's pipeline tree, as its team view last scanned it. The team view owns the one scan
 * per team and publishes the result here, so the shell's surfaces that show the active team (the
 * shared workspace tray's epic grouping, the epic repos overlay) read the same tree without a
 * second scan. Not persisted: a team view publishes again as soon as it mounts.
 */
interface TeamSurfaceState {
  trees: Record<string, DerivedPipelineTree | null | undefined>;
}

export const useTeamSurfaceStore = create<TeamSurfaceState>(() => ({ trees: {} }));

/** Publish a loaded tree. Loading gaps keep the previous grouping until its replacement arrives. */
export function publishTeamTree(teamKey: string, tree: DerivedPipelineTree | null): void {
  if (!tree || useTeamSurfaceStore.getState().trees[teamKey] === tree) return;
  useTeamSurfaceStore.setState((s) => ({ trees: { ...s.trees, [teamKey]: tree } }));
}

/** Forget `teamKey`'s tree (the team closed). */
export function clearTeamTree(teamKey: string): void {
  if (!(teamKey in useTeamSurfaceStore.getState().trees)) return;
  useTeamSurfaceStore.setState((s) => {
    const trees = { ...s.trees };
    delete trees[teamKey];
    return { trees };
  });
}

/** Move `oldKey`'s tree to `newKey` (the team was renamed). */
export function renameTeamTree(oldKey: string, newKey: string): void {
  const { trees } = useTeamSurfaceStore.getState();
  if (oldKey === newKey || !(oldKey in trees)) return;
  useTeamSurfaceStore.setState((s) => {
    const next = { ...s.trees, [newKey]: s.trees[oldKey] };
    delete next[oldKey];
    return { trees: next };
  });
}

/** `teamKey`'s published tree, reactive; null until its team view has published one. */
export function useTeamTree(teamKey: string | null): DerivedPipelineTree | null {
  return useTeamSurfaceStore((s) => (teamKey ? (s.trees[teamKey] ?? null) : null));
}

/** The status `teamKey`'s tree gives the story at `path` (null when its file gives none), or
 *  undefined while the tree doesn't list it. Redraws when that value changes, not on every tree. */
export function useTreeStoryStatus(
  teamKey: string,
  path: string | undefined,
): string | null | undefined {
  return useTeamSurfaceStore((s) => {
    const tree = path ? s.trees[teamKey] : null;
    return tree && path ? storyStatusIn(tree, path) : undefined;
  });
}

/** The status `teamKey`'s tree gives the story with id `storyId` (null when its file gives none),
 *  or undefined while the tree doesn't list it. Unlike {@link useTreeStoryStatus} it needs no
 *  file path, so a closed or named workspace's badge reads it too. */
export function useTreeStoryStatusById(
  teamKey: string,
  storyId: string | undefined,
): string | null | undefined {
  return useTeamSurfaceStore((s) => {
    const tree = storyId ? s.trees[teamKey] : null;
    return tree && storyId ? storyStatusById(tree, storyId) : undefined;
  });
}

/** The status the tree gives story `storyId`, by id. */
export function storyStatusById(
  tree: DerivedPipelineTree,
  storyId: string,
): string | null | undefined {
  const story = tree.stories?.find((s) => s.storyId === storyId);
  if (story) return story.status;
  for (const sub of tree.subEpics ?? []) {
    const status = storyStatusById(sub, storyId);
    if (status !== undefined) return status;
  }
  return undefined;
}

function storyStatusIn(tree: DerivedPipelineTree, path: string): string | null | undefined {
  const story = tree.stories?.find((s) => s.filePath === path);
  if (story) return story.status;
  for (const sub of tree.subEpics ?? []) {
    const status = storyStatusIn(sub, path);
    if (status !== undefined) return status;
  }
  return undefined;
}
