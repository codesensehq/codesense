// SPDX-License-Identifier: MIT
/**
 * A diff tile whose worktree is gone: the worktree roster no longer lists it, so the story that
 * owned it is read from what this window remembered while it was there. The body says where the
 * story merged, from the story's newest PR.
 */
import { useEffect, useState } from "react";

import { basename } from "@/shared/lib/path";
import { storyTotals, type WorktreeRow } from "@/tauri/commands";

type DiffWorktree = { kind: "context" | "source"; id: string };

export type DiffTileState = "loading" | "shown" | "gone" | "foreign";

/** What a diff tile shows: its diff, a worktree that is gone, or one that exists but isn't the
 *  story's. Until the roster reads (or while its read fails) nothing can be said. */
export function diffTileState({
  roster,
  rosterError,
  rowFound,
  worktree,
}: {
  roster: readonly WorktreeRow[] | null;
  rosterError: string | null;
  rowFound: boolean;
  worktree: DiffWorktree;
}): DiffTileState {
  if (rowFound) return "shown";
  if (!roster || rosterError) return "loading";
  const exists = roster.some((row) =>
    worktree.kind === "context"
      ? row.kind === "context" && row.id === worktree.id
      : row.kind === "story" && basename(row.path) === worktree.id,
  );
  return exists ? "foreign" : "gone";
}

const STORAGE_KEY = "codesense.diff-worktree-stories";
/** The most worktrees remembered; the oldest go first. */
const REMEMBERED_MAX = 200;

let remembered: Map<string, string> | null = null;

const idOf = (worktree: DiffWorktree) => `${worktree.kind}:${worktree.id}`;

function stories(): Map<string, string> {
  if (remembered) return remembered;
  remembered = new Map();
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (Array.isArray(saved))
      for (const pair of saved)
        if (Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string")
          remembered.set(pair[0], pair[1]);
  } catch {
    // An unreadable store remembers nothing.
  }
  return remembered;
}

/** Remembers the story `worktree` belongs to, so a gone worktree's tile can still name it. */
export function rememberDiffStory(worktree: DiffWorktree, storyId: string): void {
  const map = stories();
  const id = idOf(worktree);
  if (map.get(id) === storyId) return;
  map.delete(id);
  map.set(id, storyId);
  while (map.size > REMEMBERED_MAX) map.delete(map.keys().next().value as string);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([...map]));
  } catch {
    // A full store keeps the story for this run only.
  }
}

export function rememberedDiffStory(worktree: DiffWorktree): string | null {
  return stories().get(idOf(worktree)) ?? null;
}

export function resetDiffStoriesForTests(options: { keepStorage?: boolean } = {}): void {
  remembered = null;
  if (!options.keepStorage) localStorage.removeItem(STORAGE_KEY);
}

export interface MergedPr {
  number: number;
  /** Its page, when it is an https link. */
  url: string | null;
}

/** A merged `storyId`'s newest PR from a `story_totals` reply; null when it didn't merge. */
export function mergedPrOf(reply: unknown, storyId: string): MergedPr | null {
  const story = (reply as { stories?: Record<string, unknown> } | null)?.stories?.[storyId] as
    | { mergedAt?: unknown; prs?: { number?: unknown; url?: unknown }[] }
    | undefined;
  if (typeof story?.mergedAt !== "number") return null;
  const pr = story.prs?.[0];
  if (typeof pr?.number !== "number" || !Number.isFinite(pr.number)) return null;
  const url = typeof pr.url === "string" && pr.url.startsWith("https://") ? pr.url : null;
  return { number: pr.number, url };
}

/** `storyId`'s merged PR, read once per story; null until it arrives or with none. */
export function useMergedPr(storyId: string | null): MergedPr | null {
  const [read, setRead] = useState<{ storyId: string; pr: MergedPr | null } | null>(null);
  useEffect(() => {
    if (!storyId) return;
    let live = true;
    storyTotals({ storyIds: [storyId] })
      .then((reply) => {
        if (live) setRead({ storyId, pr: mergedPrOf(reply, storyId) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [storyId]);
  return storyId && read?.storyId === storyId ? read.pr : null;
}
