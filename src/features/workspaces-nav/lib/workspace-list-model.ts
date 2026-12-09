// SPDX-License-Identifier: MIT
/**
 * The Workspaces list's rows, from the named workspaces and the team's open workspaces: Recent
 * sorts open and closed rows together by last use, flat, each nested one with its parents as a
 * muted suffix; Open first keeps the open top-level ones in the strip's order, then the closed by
 * last use; Name sorts by name. Any workspace can have child workspaces (`parents`): the rows come
 * back as a tree too, top-level rows ordered by the sort and each row's children under it. Search
 * matches names and linked stories, and takes `agent:<name>` (workspaces holding that agent) and
 * `kind:story|named|scratch` tokens; a match shows under its parents, which a search opens.
 */
import { basename, dirname } from "@/shared/lib/path";
import type { NamedWorkspaceRow } from "@/shared/stores/named-workspaces";
import type { Workspace } from "@/shared/stores/viewer-store";

import { NO_PARENTS, parentOf, type ParentMap } from "./workspace-parents";

/** Recent: open and closed together by last use; Open first: the open ones, then the closed. */
export type WorkspaceSort = "recent" | "open" | "name";

/** How many rows Recent shows before "Show all". */
export const RECENT_LIMIT = 10;

export type WorkspaceKind = "story" | "named" | "scratch";

/** One row of the list. */
export interface WorkspaceListRow {
  id: string;
  name: string;
  /** Open in the window: in main's slot or below it. */
  open: boolean;
  /** A named workspace (rename, duplicate, delete apply), or another kind of open one. */
  named: boolean;
  kind: WorkspaceKind;
  storyId?: string;
  /** An open story workspace's story file, for its badge's stage. */
  storyFilePath?: string;
  /** The folder that holds the workspace's, which a name two rows share is told apart by. */
  folder?: string;
  /** Set on a row whose name another row has: the muted " · ‹folder›" after it. */
  suffix?: string;
  /** The names of its parents, top-level first, joined by " › "; Recent's muted suffix. Unset on
   *  a top-level row. */
  path?: string;
  lastOpenedAtMs: number;
  /** The last landing; 0 for a workspace not used since the window started and not named. */
  lastUsedAtMs: number;
  /** An agent made it, and nobody has opened it since. */
  madeBy?: string;
}

/** An open workspace that isn't a named one, as the list needs it. */
export interface OpenWorkspaceInput {
  id: string;
  name: string;
  cwd?: string;
  storyId?: string;
  storyTitle?: string;
  storyFilePath?: string;
}

/** A context-repo worktree's name: every such worktree's folder ends in `<team>/content`, so it
 *  is named by its worktree, else the last part of its branch, else the folder the worktree is. */
function contextWorktreeLabel(ws: Workspace): string | undefined {
  return (
    ws.contextWorktreeName ||
    ws.contextWorktreeBranch?.split("/").pop() ||
    basename(dirname(dirname(ws.cwd))) ||
    undefined
  );
}

/** An open workspace of the viewer's strip, as the list needs it: a story is named by its id or
 *  title, a context-repo worktree by its worktree, any other by its folder. */
export function openWorkspaceInput(ws: Workspace): OpenWorkspaceInput {
  return {
    id: ws.id,
    name:
      ws.storyId ??
      ws.storyTitle ??
      (ws.kind === "context" ? contextWorktreeLabel(ws) : undefined) ??
      (basename(ws.cwd) || undefined) ??
      ws.id,
    cwd: ws.cwd,
    storyId: ws.storyId,
    storyTitle: ws.storyTitle,
    storyFilePath: ws.kind === "story" ? ws.storyFilePath : undefined,
  };
}

/** A row with the child workspaces shown under it. */
export interface WorkspaceNode {
  row: WorkspaceListRow;
  children: WorkspaceNode[];
}

export interface WorkspaceListModel {
  /** The open top-level rows, in the strip's order. */
  open: WorkspaceListRow[];
  /** Every row, open and closed, nested or not, by the chosen sort: Recent's one flat list. */
  flat: WorkspaceListRow[];
  /** The open top-level rows with their children: Open first's first section. */
  openRoots: WorkspaceNode[];
  /** The closed top-level rows with their children. */
  savedRoots: WorkspaceNode[];
  /** Every top-level row with its children, by the chosen sort: Name's tree, and the tree a
   *  search shows. */
  roots: WorkspaceNode[];
  /** Every row with its children, whatever the search says: what "Move into" lists. */
  moveTree: WorkspaceNode[];
  /** The rows a search opens: the parents of a match. */
  forcedOpen: ReadonlySet<string>;
  /** Nothing matches the search. */
  noMatch: boolean;
}

/** A search split into its free text and its `agent:` and `kind:` tokens, lower-cased. */
export interface WorkspaceQuery {
  text: string;
  agent?: string;
  kind?: string;
}

/** The live stamps `buildWorkspaceList` freezes, by row id. */
export type UsedAt = ReadonlyMap<string, number>;

export function parseWorkspaceQuery(query: string): WorkspaceQuery {
  const out: WorkspaceQuery = { text: "" };
  const text: string[] = [];
  for (const word of query.trim().toLowerCase().split(/\s+/)) {
    const token = /^(agent|kind):(.+)$/.exec(word);
    if (token) out[token[1] as "agent" | "kind"] = token[2];
    else if (word) text.push(word);
  }
  out.text = text.join(" ");
  return out;
}

const has = (values: readonly (string | undefined)[], q: string) =>
  values.some((s) => !!s && s.toLowerCase().includes(q));

/**
 * Whether a row matches the search: free text on its name, story id or story title; `agent:` on
 * the names of the agents running in it; `kind:` on story, named or scratch.
 */
export function matchesWorkspace(
  row: Pick<WorkspaceListRow, "name" | "storyId"> & { kind?: WorkspaceKind },
  query: string | WorkspaceQuery,
  storyTitle?: string,
  agentNames: readonly string[] = [],
  tileNames: readonly string[] = [],
): boolean {
  const q = typeof query === "string" ? parseWorkspaceQuery(query) : query;
  if (q.text && !has([row.name, row.storyId, storyTitle, ...tileNames], q.text)) return false;
  if (q.agent && !has(agentNames, q.agent)) return false;
  if (q.kind && !row.kind?.startsWith(q.kind)) return false;
  return true;
}

const byName = (a: WorkspaceListRow, b: WorkspaceListRow) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function sortSaved(rows: WorkspaceListRow[], sort: WorkspaceSort): WorkspaceListRow[] {
  return [...rows].sort((a, b) =>
    sort === "name" ? byName(a, b) : b.lastUsedAtMs - a.lastUsedAtMs || byName(a, b),
  );
}

/** The name of the folder that holds `cwd`: for `/code/site-ctx/content`, site-ctx. */
export function folderOf(cwd: string | undefined): string | undefined {
  return (cwd && basename(dirname(cwd))) || undefined;
}

/** Gives each row whose name another row has its folder as a suffix. */
function withSuffixes(rows: WorkspaceListRow[]): void {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const key = row.name.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const row of rows) {
    if (row.folder && (counts.get(row.name.trim().toLowerCase()) ?? 0) > 1) row.suffix = row.folder;
  }
}

const madeByOf = (row: NamedWorkspaceRow): string | undefined =>
  row.createdBy !== "person" && !row.open ? row.createdBy.agentSession : undefined;

/** A story workspace closed from the list, as the model reads it. */
export interface ClosedStoryInput {
  id: string;
  name: string;
  storyId: string;
  storyFilePath?: string;
  closedAtMs: number;
}

export function buildWorkspaceList(input: {
  named: readonly NamedWorkspaceRow[];
  /** The team's open workspaces, in the strip's order. */
  openWorkspaces: readonly OpenWorkspaceInput[];
  /** Story workspaces closed from the list, which keep a closed row until they open again. */
  closedStories?: readonly ClosedStoryInput[];
  /** Where each workspace sits: child id to parent id. Absent, every row is top-level. */
  parents?: ParentMap;
  query: string;
  sort: WorkspaceSort;
  /** The names of the agents running in each workspace, for `agent:`. */
  agentNames?: ReadonlyMap<string, readonly string[]>;
  /** The names of each workspace's tile groups and tiles, which free text also matches. */
  tileNames?: ReadonlyMap<string, readonly string[]>;
  /** When story and scratch workspaces were last used (they have no record to hold it). */
  usedAt?: UsedAt;
  /** Stamps to sort by instead of the live ones, while the list is hovered or focused, so a
   *  landing doesn't move rows under the pointer. A row it doesn't hold uses its live stamp. */
  frozen?: UsedAt | null;
}): WorkspaceListModel {
  const { named, openWorkspaces, query, sort, agentNames, tileNames } = input;
  const parents = input.parents ?? NO_PARENTS;
  const stamp = (id: string, live: number) => input.frozen?.get(id) ?? live;
  const namedById = new Map(named.map((n) => [n.id, n]));
  const titles = new Map<string, string>();
  const fromNamed = (n: NamedWorkspaceRow): WorkspaceListRow => ({
    id: n.id,
    name: n.name,
    open: n.open,
    named: true,
    kind: "named",
    storyId: n.storyId,
    folder: folderOf(n.cwd),
    lastOpenedAtMs: n.lastOpenedAtMs,
    lastUsedAtMs: stamp(n.id, n.lastUsedAtMs),
    madeBy: madeByOf(n),
  });

  const open: WorkspaceListRow[] = [];
  const seen = new Set<string>();
  for (const ws of openWorkspaces) {
    seen.add(ws.id);
    const n = namedById.get(ws.id);
    if (ws.storyTitle) titles.set(ws.id, ws.storyTitle);
    open.push(
      n
        ? { ...fromNamed(n), open: true, storyFilePath: ws.storyFilePath }
        : {
            id: ws.id,
            name: ws.name,
            open: true,
            named: false,
            kind: ws.storyId ? "story" : "scratch",
            storyId: ws.storyId,
            storyFilePath: ws.storyFilePath,
            folder: folderOf(ws.cwd),
            lastOpenedAtMs: 0,
            lastUsedAtMs: stamp(ws.id, input.usedAt?.get(ws.id) ?? 0),
          },
    );
  }
  // An open named workspace the strip doesn't hold yet still shows as open, after the rest.
  for (const n of named) if (n.open && !seen.has(n.id)) open.push(fromNamed(n));
  for (const n of named) if (n.open) seen.add(n.id);

  const closed = named.filter((n) => !seen.has(n.id)).map(fromNamed);
  for (const c of input.closedStories ?? []) {
    if (seen.has(c.id) || namedById.has(c.id)) continue;
    seen.add(c.id);
    closed.push({
      id: c.id,
      name: c.name,
      open: false,
      named: false,
      kind: "story",
      storyId: c.storyId,
      storyFilePath: c.storyFilePath,
      lastOpenedAtMs: c.closedAtMs,
      lastUsedAtMs: stamp(c.id, input.usedAt?.get(c.id) ?? c.closedAtMs),
    });
  }
  withSuffixes([...open, ...closed]);
  const parsed = parseWorkspaceQuery(query);
  const matches = (row: WorkspaceListRow) =>
    matchesWorkspace(
      row,
      parsed,
      titles.get(row.id),
      agentNames?.get(row.id),
      tileNames?.get(row.id),
    );

  const all = [...open, ...closed];
  const rowById = new Map(all.map((row) => [row.id, row]));
  // A workspace sits under its parent when the list holds the parent and no loop runs through
  // it; any other is top-level.
  const placedUnder = (id: string): string | undefined => {
    const parent = parentOf(parents, id);
    if (parent === undefined || !rowById.has(parent) || inLoop(parents, id)) return undefined;
    return parent;
  };
  const childIds = new Map<string, string[]>();
  for (const row of all) {
    const parent = placedUnder(row.id);
    if (parent === undefined) continue;
    const list = childIds.get(parent);
    if (list) list.push(row.id);
    else childIds.set(parent, [row.id]);
  }
  for (const row of all) {
    const names: string[] = [];
    for (let at = placedUnder(row.id); at !== undefined; at = placedUnder(at))
      names.unshift(rowById.get(at)!.name);
    if (names.length > 0) row.path = names.join(" › ");
  }
  const searching = query.trim() !== "";
  const forcedOpen = new Set<string>();
  // The children order: by name for Name, else by last use.
  const order = sort === "name" ? "name" : "recent";
  // `narrow` keeps only the rows that match the search and the parents above them.
  const treeOf = (narrow: boolean) => {
    const nodeOf = (row: WorkspaceListRow): WorkspaceNode | null => {
      const kids = sortSaved(
        (childIds.get(row.id) ?? []).map((id) => rowById.get(id)!),
        order,
      )
        .map(nodeOf)
        .filter((node): node is WorkspaceNode => node !== null);
      if (narrow && !matches(row) && kids.length === 0) return null;
      if (narrow && searching && kids.length > 0) forcedOpen.add(row.id);
      return { row, children: kids };
    };
    return (rows: WorkspaceListRow[]) =>
      rows.map(nodeOf).filter((node): node is WorkspaceNode => node !== null);
  };
  const nodesOf = treeOf(true);
  const topLevel = (rows: WorkspaceListRow[]) =>
    rows.filter((r) => placedUnder(r.id) === undefined);
  const openRoots = nodesOf(topLevel(open));
  const savedRoots = nodesOf(sortSaved(topLevel(closed), sort));
  const roots = nodesOf(sortSaved(topLevel(all), order));
  const flat = sortSaved(all.filter(matches), order);
  const moveTree = treeOf(false)(sortSaved(topLevel(all), order));
  return {
    open: openRoots.map((n) => n.row),
    flat,
    openRoots,
    savedRoots,
    roots,
    moveTree,
    forcedOpen,
    noMatch: searching && roots.length === 0,
  };
}

/** One line of the "Move into" tree: a workspace a row can move under, and how deep it sits. */
export interface MoveTarget {
  id: string;
  name: string;
  depth: number;
}

/**
 * The workspaces `id` can move under, as a tree in reading order: everything but `id` itself and
 * what sits under it. A search keeps the names that match and the parents above them.
 */
export function moveTargetsOf(
  tree: readonly WorkspaceNode[],
  id: string,
  query = "",
): MoveTarget[] {
  const q = query.trim().toLowerCase();
  const walk = (nodes: readonly WorkspaceNode[], depth: number): MoveTarget[] =>
    nodes.flatMap((node) => {
      if (node.row.id === id) return [];
      const below = walk(node.children, depth + 1);
      const hit = !q || node.row.name.toLowerCase().includes(q);
      return hit || below.length > 0
        ? [{ id: node.row.id, name: node.row.name, depth }, ...below]
        : [];
    });
  return walk(tree, 0);
}

/** Whether `id`'s parents lead back to `id`. */
function inLoop(parents: ParentMap, id: string): boolean {
  const seen = new Set<string>();
  for (let at = parentOf(parents, id); at !== undefined; at = parentOf(parents, at)) {
    if (at === id) return true;
    if (seen.has(at)) return false;
    seen.add(at);
  }
  return false;
}

/** An agent session placed in the list: under its workspace's row, or in no workspace. */
export interface PlacedAgent<T> {
  workspaceId: string | null;
  agent: T;
}

/** Agents by workspace id; those in no workspace under `null`. */
export function agentsByWorkspace<T>(placed: readonly PlacedAgent<T>[]): Map<string | null, T[]> {
  const out = new Map<string | null, T[]>();
  for (const { workspaceId, agent } of placed) {
    const list = out.get(workspaceId);
    if (list) list.push(agent);
    else out.set(workspaceId, [agent]);
  }
  return out;
}

/** "now", "4m", "1h", "yesterday", "Mon" (within 6 days), then "28 Nov": when it was last used. */
export function whenText(ms: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(ms)) / 86_400_000);
  const minutes = Math.floor((now - ms) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (days <= 0) return `${Math.floor(minutes / 60)}h`;
  if (days === 1) return "yesterday";
  if (days < 7) return new Date(ms).toLocaleDateString(undefined, { weekday: "short" });
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
