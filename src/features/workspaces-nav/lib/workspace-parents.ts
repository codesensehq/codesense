// SPDX-License-Identifier: MIT
/**
 * Where a workspace sits in the Workspaces list. Any workspace can have child workspaces; the
 * placement is one map, child id to parent id, kept per context repo. A workspace with no entry
 * is at the top level. Nesting is placement in the list only: slots, tiles, agents and worktrees
 * never change with it.
 *
 * Everything here is pure, so the list, the drag and drill work, the header breadcrumb and the
 * move verb for agents all call the same functions.
 */

/** Child workspace id to parent workspace id. */
export type ParentMap = Readonly<Record<string, string>>;

/** Indentation stops growing after this many levels. */
const MAX_INDENT_LEVELS = 4;

export const NO_PARENTS: ParentMap = Object.freeze({});

/** The result of a placement edit: the new map, or why it was refused. */
export type PlacementResult = { ok: true; parents: ParentMap } | { ok: false; reason: string };

/** The workspace's parent, or undefined at the top level. */
export function parentOf(parents: ParentMap, id: string): string | undefined {
  return Object.hasOwn(parents, id) ? parents[id] : undefined;
}

/** `id`'s children, in the order they were placed. */
export function childrenOf(parents: ParentMap, id: string): string[] {
  return Object.keys(parents).filter((child) => parents[child] === id);
}

/** `id`'s ancestors, nearest first, ending at its top-level ancestor. A loop in the data ends
 *  the walk instead of hanging it. */
export function ancestors(parents: ParentMap, id: string): string[] {
  const out: string[] = [];
  const seen = new Set([id]);
  for (
    let at = parentOf(parents, id);
    at !== undefined && !seen.has(at);
    at = parentOf(parents, at)
  ) {
    out.push(at);
    seen.add(at);
  }
  return out;
}

/** Every workspace under `id`, nearest first. */
export function descendants(parents: ParentMap, id: string): string[] {
  const byParent = new Map<string, string[]>();
  for (const child of Object.keys(parents)) {
    const list = byParent.get(parents[child]);
    if (list) list.push(child);
    else byParent.set(parents[child], [child]);
  }
  const out: string[] = [];
  const seen = new Set([id]);
  let level = [id];
  while (level.length > 0) {
    const next: string[] = [];
    for (const at of level)
      for (const child of byParent.get(at) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        out.push(child);
        next.push(child);
      }
    level = next;
  }
  return out;
}

/** How many levels down `id` is: 0 at the top level. */
export function depth(parents: ParentMap, id: string): number {
  return ancestors(parents, id).length;
}

/** The levels a row at `depth` is indented by, which stop at {@link MAX_INDENT_LEVELS}. */
export function indentLevel(levels: number): number {
  return Math.min(Math.max(levels, 0), MAX_INDENT_LEVELS);
}

/** The top-level workspace `id` sits under (itself when it is one). */
export function topLevelOf(parents: ParentMap, id: string): string {
  const chain = ancestors(parents, id);
  return chain.length > 0 ? chain[chain.length - 1] : id;
}

/**
 * Puts `id` under `parentId`, or at the top level when `parentId` is null. Refuses a workspace
 * that isn't known, a move into itself or into one of its own descendants, and a parent that
 * isn't known, each with a reason a person can read. Placing a workspace where it already is
 * changes nothing.
 */
export function setParent(
  parents: ParentMap,
  id: string,
  parentId: string | null,
  known: ReadonlySet<string>,
): PlacementResult {
  if (!known.has(id)) return { ok: false, reason: "That workspace doesn't exist." };
  if (parentId === null) {
    if (parentOf(parents, id) === undefined) return { ok: true, parents };
    const { [id]: _removed, ...rest } = parents;
    return { ok: true, parents: rest };
  }
  if (!known.has(parentId))
    return { ok: false, reason: "The workspace to move into doesn't exist." };
  if (parentId === id) return { ok: false, reason: "A workspace can't be moved into itself." };
  if (ancestors(parents, parentId).includes(id))
    return { ok: false, reason: "A workspace can't be moved into one of its own children." };
  if (parentOf(parents, id) === parentId) return { ok: true, parents };
  return { ok: true, parents: { ...parents, [id]: parentId } };
}

/** Where on a row a dragged workspace is dropped: onto it (to nest under it), or above or below
 *  it (to sit beside it). */
export type DropZone = "into" | "before" | "after";

/** Where a drop leaves the dragged workspace: under `parentId` (null: the top level), or why not. */
export type DropPlacement = { ok: true; parentId: string | null } | { ok: false; reason: string };

/**
 * Where workspace `id`, dropped on `targetId`, would sit: under it for "into", else beside it, under
 * the target's own parent. The refusals are {@link setParent}'s (a move into itself or one of its
 * own descendants); a drop beside itself is refused too, as it moves nothing.
 */
export function dropPlacement(
  parents: ParentMap,
  id: string,
  targetId: string,
  zone: DropZone,
): DropPlacement {
  if (id === targetId)
    return {
      ok: false,
      reason:
        zone === "into"
          ? "A workspace can't be moved into itself."
          : "A workspace can't be moved beside itself.",
    };
  const parentId = zone === "into" ? targetId : (parentOf(parents, targetId) ?? null);
  const placed = setParent(parents, id, parentId, new Set([id, targetId, parentId ?? id]));
  return placed.ok ? { ok: true, parentId } : { ok: false, reason: placed.reason };
}

/** `id` and everything under it: the workspaces a drill into `id` shows. */
export function subtreeOf(parents: ParentMap, id: string): string[] {
  return [id, ...descendants(parents, id)];
}

/**
 * Takes `id` out of the tree: its children move up to its parent, or to the top level when it was
 * one. Nothing is deleted with it. Other ids are left as they are.
 */
export function removeWorkspace(parents: ParentMap, id: string): ParentMap {
  const up = parentOf(parents, id);
  const out: Record<string, string> = {};
  for (const [child, parent] of Object.entries(parents)) {
    if (child === id) continue;
    if (parent !== id) out[child] = parent;
    else if (up !== undefined) out[child] = up;
  }
  return out;
}

/** The tree without placements that name a workspace `known` doesn't hold. A child whose parent
 *  is gone moves to the top level; the children of a gone workspace move up. */
export function pruneParents(parents: ParentMap, known: ReadonlySet<string>): ParentMap {
  let out = parents;
  for (const id of new Set([...Object.keys(parents), ...Object.values(parents)]))
    if (!known.has(id)) out = removeWorkspace(out, id);
  return out;
}

/** What a collapsed workspace's descendants say: an agent needs the person, or one is working. */
export type RollMark = "needs" | "working";

const STRENGTH: Record<RollMark, number> = { needs: 2, working: 1 };

/** The status-mark glyph each roll-up mark draws. */
export const ROLL_MARK_GLYPH: Record<RollMark, "question" | "thinking"> = {
  needs: "question",
  working: "thinking",
};

/** The word each roll-up mark says for a workspace. */
export const ROLL_MARK_WORD: Record<RollMark, string> = {
  needs: "needs you",
  working: "working",
};

/** What a roll-up mark adds to a collapsed workspace's accessible name; working adds none. */
export const ROLL_MARK_NAME: Partial<Record<RollMark, string>> = { needs: "one needs you" };

/** The stronger of two marks; needs-you beats working. */
export function strongestMark(
  a: RollMark | undefined,
  b: RollMark | undefined,
): RollMark | undefined {
  if (!a) return b;
  if (!b) return a;
  return STRENGTH[a] >= STRENGTH[b] ? a : b;
}

export interface RollUp {
  /** Descendant workspaces, not tiles. */
  count: number;
  mark?: RollMark;
}

/**
 * A collapsed workspace's roll-up: how many workspaces sit under it, at any depth, and the
 * strongest mark among them. `markOf` reads one workspace's own mark; `exists` limits the count
 * to workspaces the list holds.
 */
export function rollUp(
  parents: ParentMap,
  id: string,
  markOf: (id: string) => RollMark | undefined,
  exists: (id: string) => boolean = () => true,
): RollUp {
  let count = 0;
  let mark: RollMark | undefined;
  for (const below of descendants(parents, id)) {
    if (!exists(below)) continue;
    count += 1;
    mark = strongestMark(mark, markOf(below));
  }
  return mark ? { count, mark } : { count };
}

/** Whether two placement maps hold the same entries. */
export function sameParents(a: ParentMap, b: ParentMap): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => b[k] === a[k]);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** The saved placements by repo, kept to well-formed entries: a non-empty id under a different
 *  non-empty id. A repo with none left is dropped. */
export function sanitizeParentsByRepo(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!isObject(raw)) return out;
  for (const [repo, map] of Object.entries(raw)) {
    if (!isObject(map)) continue;
    const parents: Record<string, string> = {};
    for (const [child, parent] of Object.entries(map))
      if (child && typeof parent === "string" && parent && parent !== child)
        parents[child] = parent;
    if (Object.keys(parents).length > 0) out[repo] = parents;
  }
  return out;
}

/** The saved flags for the teams whose layouts were migrated. A flag with no team part is
 *  dropped, so each team runs once on its own. */
export function sanitizeMigratedTeams(raw: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (isObject(raw))
    for (const [team, done] of Object.entries(raw))
      if (done === true && team.includes(":")) out[team] = true;
  return out;
}

/** The saved flags for the teams whose old groups were migrated. A flag an older version set for
 *  a whole repo (a key with no team part) is kept: it marks every team of that repo as done, so a
 *  parent the person deleted since is never made again. */
export function sanitizeParentsMigrated(raw: unknown): Record<string, true> {
  const out: Record<string, true> = {};
  if (isObject(raw))
    for (const [key, done] of Object.entries(raw)) if (done === true && key) out[key] = true;
  return out;
}

/** The saved drill by repo, kept to non-empty workspace ids. */
export function sanitizeDrillByRepo(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isObject(raw))
    for (const [repo, id] of Object.entries(raw))
      if (repo && typeof id === "string" && id) out[repo] = id;
  return out;
}
