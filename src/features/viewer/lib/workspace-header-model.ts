// SPDX-License-Identifier: MIT
/**
 * What a story workspace's header reads, as pure functions: the chain of who launched the story's
 * lead, the needs chip from the needs-you set narrowed to the story, and the Diff button's state;
 * and the breadcrumb of any nested workspace.
 * The header component draws them; these never read a store.
 */
import type { LeadDiff } from "@/features/git-sync/lib/types";
import {
  diffWorktreeOfRow,
  type StoryWorktreeRow,
} from "@/features/git-sync/lib/use-story-worktrees";
import {
  ancestors,
  childrenOf,
  parentOf,
  type ParentMap,
} from "@/features/workspaces-nav/lib/workspace-parents";
import { extractFrontmatterBlock } from "@/shared/lib/worktree/resolve";
import { tileKeyOf } from "@/shared/tiling/tile-kinds";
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
  | { state: "changes"; count: number; worktree: string }
  | { state: "clean" }
  | { state: "lead-only" }
  | { state: "merged"; worktree: string | null }
  | { state: "none" };

/** The Diff tile key a story worktree row opens, as the diff tile names its worktree. */
const diffKeyOf = (row: StoryWorktreeRow) =>
  tileKeyOf({ kind: "diff", worktree: diffWorktreeOfRow(row) });

/** Context worktrees before source ones, keeping each kind's order. */
const contextFirst = (rows: readonly StoryWorktreeRow[]) => [
  ...rows.filter((row) => row.kind === "context"),
  ...rows.filter((row) => row.kind !== "context"),
];

export function diffState(input: {
  rows: readonly StoryWorktreeRow[];
  merged: boolean;
  storyId: string;
  /** The lead's combined diff, when the story's work item is known. */
  lead?: LeadDiff | null;
}): DiffState {
  const { rows, merged, storyId, lead } = input;
  const ordered = contextFirst(rows);
  if (merged) return { state: "merged", worktree: ordered[0] ? diffKeyOf(ordered[0]) : null };
  // The Diff opens a changed worktree, never an unchanged one beside it.
  const changed = ordered.filter((row) => (row.count ?? 0) > 0);
  if (changed.length > 0) {
    // The count is the opened worktree's own, as its tile lists it.
    return { state: "changes", count: changed[0].count ?? 0, worktree: diffKeyOf(changed[0]) };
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
      return diff.worktree
        ? { label: "Diff · merged", tip: "The story merged", live: true }
        : { label: "Diff · merged", tip: "The story merged and its worktree is gone", live: false };
    case "none":
      return { label: "No worktree yet", tip: "The story has no worktree yet", live: false };
  }
}

/** The PR a story file's front matter names in `pr` (`#12`, `12` or a pull URL), or null. */
export function storyPr(text: string): number | null {
  const front = extractFrontmatterBlock(text) ?? "";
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

/** A merged story's figures from `story_totals`: its span, its cost and its newest merged PR. */
export interface MergedFacts {
  /** From the story's first activity to its merge. Not `totals.wallMs`: seat walls summed over
   *  concurrent seats overcount. */
  spanMs: number | null;
  costUsd: number | null;
  pr: number | null;
}

/** The figures `story_totals` gives `storyId`; each null when the reply has none (pending, an
 *  error, or a reason in place of the figure). A span is known only when the merge comes after
 *  the first activity. */
export function mergedFacts(reply: unknown, storyId: string): MergedFacts {
  const story = (reply as { stories?: Record<string, unknown> } | null)?.stories?.[storyId] as
    | {
        totals?: { costUsd?: unknown };
        firstActivityAt?: unknown;
        mergedAt?: unknown;
        prs?: { number?: unknown }[];
      }
    | undefined;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const first = num(story?.firstActivityAt);
  const merged = num(story?.mergedAt);
  const span = first !== null && merged !== null ? merged - first : 0;
  return {
    spanMs: span > 0 ? span : null,
    costUsd: num(story?.totals?.costUsd),
    pr: num(story?.prs?.[0]?.number),
  };
}

/** A span as the merged line reads it: "3d", "5h" or "40m" (at least "1m"). */
export function spanText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes >= 24 * 60) return `${Math.round(minutes / (24 * 60))}d`;
  if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
  return `${minutes}m`;
}

/** One step of the breadcrumb: a workspace and the name it shows. */
export interface Crumb {
  id: string;
  name: string;
}

/**
 * The breadcrumb for workspace `id`, top-level first and ending with `id` itself: `Checkout ›
 * Payments › Card form`. A top-level workspace without children has none, so it looks as it did
 * before nesting, and one with children has its own name as the only crumb. A parent `known`
 * doesn't hold ends the chain there. `nameOf` gives a workspace's name.
 */
export function crumbsOf(
  parents: ParentMap,
  id: string,
  known: ReadonlySet<string>,
  nameOf: (id: string) => string,
): Crumb[] {
  const chain: string[] = [];
  for (const up of ancestors(parents, id)) {
    if (!known.has(up)) break;
    chain.unshift(up);
  }
  if (chain.length === 0 && !childrenOf(parents, id).some((c) => known.has(c))) return [];
  return [...chain, id].map((at) => ({ id: at, name: nameOf(at) }));
}

/** The crumbs a narrow header draws: the first, "…" standing for the middle ones, then the
 *  current. With nothing in the middle there is nothing to fold. */
export function foldCrumbs(crumbs: readonly Crumb[]): {
  head: Crumb[];
  hidden: Crumb[];
  tail: Crumb[];
} {
  if (crumbs.length <= 2)
    return { head: [...crumbs.slice(0, -1)], hidden: [], tail: crumbs.slice(-1) };
  return { head: crumbs.slice(0, 1), hidden: crumbs.slice(1, -1), tail: crumbs.slice(-1) };
}

/**
 * The workspaces ▾ lists for `id`: its parent's other children, or at the top level its own
 * children. `back`, the workspace the person came from, comes first when it is known and isn't
 * `id`, even when it is no sibling, so returning is one click; the rest keep their placed order.
 */
export function siblingIds(
  parents: ParentMap,
  id: string,
  known: ReadonlySet<string>,
  back?: string,
): { ids: string[]; back: string | null } {
  const parent = parentOf(parents, id);
  const group = parent !== undefined && known.has(parent) ? parent : id;
  const others = childrenOf(parents, group).filter((c) => c !== id && known.has(c));
  const from = back && back !== id && known.has(back) ? back : null;
  return { ids: from ? [from, ...others.filter((c) => c !== from)] : others, back: from };
}
