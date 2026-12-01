// SPDX-License-Identifier: MIT
/**
 * A diff tile's story worktrees, for its body and its bar's picker: the worktree its key names
 * gives the story, and the story's worktree list (`useStoryWorktrees`) gives the rows.
 *
 * A diff key's worktree id is the context worktree's id, a source worktree's folder name, or a
 * machine's story workspace id: each is a local id, which a source worktree's path is not.
 */
import { useEffect, useMemo, type ReactNode } from "react";

import {
  diffWorktreeOfRow,
  namesStory,
  useStoryWorktrees,
  type StoryWorktreeRow,
} from "@/features/git-sync/lib/use-story-worktrees";
import { basename } from "@/shared/lib/path";
import { isRemoteWorkspace } from "@/shared/lib/workspace-location";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { WorktreeRow } from "@/tauri/commands";

import { rememberDiffStory, rememberedDiffStory } from "../lib/diff-gone";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import { DiffWorktreesContext, type DiffWorktreeRow } from "./tile-tab-faces";

type DiffWorktree = { kind: "context" | "source"; id: string };

/** The story whose worktree `worktree` is, from the worktree roster or a machine's story
 *  workspace; null when neither knows it. */
export function storyOfDiffWorktree(
  rows: readonly WorktreeRow[],
  workspaces: Record<string, readonly Workspace[]>,
  worktree: DiffWorktree,
): string | null {
  if (worktree.kind === "context") {
    const context = rows.find((r) => r.kind === "context" && r.id === worktree.id);
    if (!context || context.kind !== "context") return null;
    for (const r of rows)
      if (r.kind === "story" && namesStory(context, r.storyId)) return r.storyId;
    // A story with no source worktree yet: its id is the context worktree's name.
    return context.name.replace(/-ctx$/i, "");
  }
  for (const r of rows)
    if (r.kind === "story" && basename(r.path) === worktree.id) return r.storyId;
  for (const list of Object.values(workspaces))
    for (const ws of list)
      if (ws.kind === "story" && ws.id === worktree.id && isRemoteWorkspace(ws))
        return ws.storyId ?? ws.id;
  return null;
}

/** A story worktree list row as a diff names it, or null for a machine's row with no handle. */
function diffRowOf(
  row: StoryWorktreeRow,
  handleOf: (wsId: string) => string | null,
): DiffWorktreeRow | null {
  const base = {
    kind: row.kind,
    branch: row.branch ?? "(no branch)",
    files: row.count ?? null,
    path: row.path,
  };
  if (row.machine) {
    const wsId = diffWorktreeOfRow(row).id;
    const handle = handleOf(wsId);
    if (!handle) return null;
    return {
      ...base,
      id: wsId,
      machine: row.machine.label,
      offline: row.state ?? undefined,
      repo: { kind: "remote", machineId: row.machine.id, handle },
    };
  }
  return { ...base, id: diffWorktreeOfRow(row).id, repo: { kind: "local", cwd: row.path } };
}

/** A machine story workspace's handle, by its id. */
function handleIn(workspaces: Record<string, readonly Workspace[]>, wsId: string): string | null {
  for (const list of Object.values(workspaces))
    for (const ws of list)
      if (ws.id === wsId && isRemoteWorkspace(ws)) return ws.location.handle ?? null;
  return null;
}

/** Provides a diff tile's story worktrees below it; any other tile passes its children through. */
export function DiffWorktreesProvider({
  tileKey,
  children,
}: {
  tileKey: string;
  children: ReactNode;
}) {
  const ref = tileRefOfKey(tileKey);
  if (ref?.kind !== "diff") return <>{children}</>;
  return <StoryDiffWorktrees worktree={ref.worktree}>{children}</StoryDiffWorktrees>;
}

function StoryDiffWorktrees({
  worktree,
  children,
}: {
  worktree: DiffWorktree;
  children: ReactNode;
}) {
  const roster = useWorktreeRosterStore((s) => s.rows);
  const workspaces = useViewerStore((s) => s.workspaces);
  const liveStory = useMemo(
    () => storyOfDiffWorktree(roster ?? [], workspaces, worktree),
    [roster, workspaces, worktree],
  );
  // A gone worktree's story is the one this window last saw it in.
  useEffect(() => {
    if (liveStory) rememberDiffStory(worktree, liveStory);
  }, [liveStory, worktree]);
  const storyId = liveStory ?? rememberedDiffStory(worktree);
  const { rows } = useStoryWorktrees(storyId ?? "", storyId !== null);
  const value = useMemo(
    () => rows.flatMap((row) => diffRowOf(row, (wsId) => handleIn(workspaces, wsId)) ?? []),
    [rows, workspaces],
  );
  return <DiffWorktreesContext.Provider value={value}>{children}</DiffWorktreesContext.Provider>;
}
