// SPDX-License-Identifier: MIT
/**
 * What a story workspace's header reads, as pure functions: the chain of who launched the story's
 * lead, the needs chip from the needs-you set narrowed to the story, and the Diff button's state.
 * The header component draws them; these never read a store.
 */
import type { LeadDiff } from "@/features/git-sync/lib/types";
import type { StoryWorktreeRow } from "@/features/git-sync/lib/use-story-worktrees";
import type { SessionListRow } from "@/tauri/commands";

/**
 * The names above the story lead, root first: the session that launched it, the one that
 * launched that, and so on (`launchedBy` names a handle or a session id). A launcher no row lists
 * ends the chain, as does a loop.
 */
export function leadChain(
  lead: SessionListRow | null,
  rows: readonly SessionListRow[] | null,
): string[] {
  const names: string[] = [];
  const seen = new Set<SessionListRow>();
  let at = lead;
  while (at?.launchedBy && names.length < 8) {
    const by = at.launchedBy;
    const up = rows?.find((row) => row.handle === by || row.sessionId === by);
    if (!up || seen.has(up)) break;
    seen.add(up);
    names.unshift(up.displayName);
    at = up;
  }
  return names;
}

/** One row of the host's `needsYou` topic: what waits on the person. */
export interface NeedsYouRow {
  id: string;
  kind: string;
  /** The session the item is about. */
  session: string;
  question?: string;
  summary?: string;
}

/** The set's items about the story: those whose session works on it. */
export function storyNeeds(
  items: readonly NeedsYouRow[],
  rows: readonly SessionListRow[] | null,
  storyId: string,
): NeedsYouRow[] {
  const onStory = new Set(
    (rows ?? [])
      .filter((row) => row.story === storyId)
      .flatMap((row) => [row.sessionId ?? "", row.handle]),
  );
  return items.filter((item) => onStory.has(item.session));
}

/** The needs chip's words, "‹N› ‹kind›: ‹summary›", or null with nothing waiting. */
export function needsChipText(items: readonly NeedsYouRow[]): string | null {
  const first = items[0];
  if (!first) return null;
  const summary = first.question ?? first.summary ?? "";
  return `${items.length} ${first.kind}${summary ? `: ${summary}` : ""}`;
}

/**
 * The Diff button's five states: (a) changes, (b) a worktree with no changes, (c) only the lead's
 * worktree with nothing for this story, (d) merged, (e) no worktree yet. Only (a) and (d) act.
 */
export type DiffState =
  | { state: "changes"; count: number; worktree: string | null }
  | { state: "clean" }
  | { state: "lead-only" }
  | { state: "merged"; worktree: string | null }
  | { state: "none" };

/** The Diff tile key a story worktree row opens: a context worktree's, else none. */
function diffKeyOf(row: StoryWorktreeRow | undefined): string | null {
  return row?.kind === "context" ? `diff:${row.key}` : null;
}

export function diffState(input: {
  rows: readonly StoryWorktreeRow[];
  merged: boolean;
  storyId: string;
  /** The lead's combined diff, when the story's work item is known. */
  lead?: LeadDiff | null;
}): DiffState {
  const { rows, merged, storyId, lead } = input;
  const context = rows.find((row) => row.kind === "context");
  if (merged) return { state: "merged", worktree: diffKeyOf(context) };
  const changed = rows.filter((row) => (row.count ?? 0) > 0);
  if (changed.length > 0) {
    const count = changed.reduce((sum, row) => sum + (row.count ?? 0), 0);
    return {
      state: "changes",
      count,
      worktree: diffKeyOf(changed.find((r) => r.kind === "context") ?? context),
    };
  }
  if (rows.length > 0) return { state: "clean" };
  const branches = lead?.branches ?? [];
  const forStory = branches.some((b) => b.story.toLowerCase() === storyId.toLowerCase());
  if (!forStory && branches.some((b) => b.own)) return { state: "lead-only" };
  return { state: "none" };
}

/** The Diff button's label and tooltip for a state, and whether it acts. */
export function diffFace(diff: DiffState): { label: string; tip: string; live: boolean } {
  switch (diff.state) {
    case "changes":
      return {
        label: `Diff · ${diff.count}`,
        tip: `${diff.count} changed files against main`,
        live: true,
      };
    case "clean":
      return { label: "Diff", tip: "The story's worktree has no changes", live: false };
    case "lead-only":
      return {
        label: "Diff",
        tip: "The lead's worktree has nothing for this story",
        live: false,
      };
    case "merged":
      return { label: "Diff · merged", tip: "The story merged", live: true };
    case "none":
      return { label: "No worktree yet", tip: "The story has no worktree yet", live: false };
  }
}

/** The PR a story file's front matter names in `pr` (`#12`, `12` or a pull URL), or null. */
export function storyPr(text: string): number | null {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
  const value = /^pr:[ \t]*["']?([^"'\n]*?)["']?[ \t]*$/m.exec(front)?.[1] ?? "";
  const n = /(?:^#?|\/pull\/)(\d+)$/.exec(value.trim())?.[1];
  return n ? Number(n) : null;
}

/** "Merged in #‹n› after ‹duration›, $‹cost›", each part left out when it is not known. */
export function mergedLine(m: {
  pr?: number | null;
  duration?: string | null;
  cost?: number | null;
}) {
  let line = "Merged";
  if (m.pr) line += ` in #${m.pr}`;
  if (m.duration) line += ` after ${m.duration}`;
  if (m.cost != null) line += `, $${m.cost.toFixed(2)}`;
  return line;
}
