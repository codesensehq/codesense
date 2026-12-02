// SPDX-License-Identifier: MIT
/**
 * The Workspaces list's rows, from the named workspaces, the team's open workspaces and its
 * groups: open rows first, in the strip's order, then saved rows by last use (or by name), each
 * group's members under its header. Search matches names and linked stories.
 */
import type { NamedWorkspaceRow } from "@/shared/stores/named-workspaces";

export type WorkspaceSort = "recent" | "name";

/** One row of the list. */
export interface WorkspaceListRow {
  id: string;
  name: string;
  /** Open in the bottom pane. */
  open: boolean;
  /** Saved at least once. A story's workspace counts as saved: it always comes back. */
  saved: boolean;
  /** A named workspace (rename, duplicate, save, delete apply), or another kind of open one. */
  named: boolean;
  storyId?: string;
  /** An open story workspace's story file, for its badge's stage. */
  storyFilePath?: string;
  lastOpenedAtMs: number;
  /** An agent made and saved it, and nobody has opened it since. */
  madeBy?: string;
}

/** An open workspace that isn't a named one, as the list needs it. */
export interface OpenWorkspaceInput {
  id: string;
  name: string;
  storyId?: string;
  storyTitle?: string;
  storyFilePath?: string;
}

export interface GroupInput {
  id: string;
  name: string;
  workspaceIds: readonly string[];
}

export interface WorkspaceListGroup {
  id: string;
  name: string;
  /** Its place among the team's groups, for its ⌃⌘ key. */
  index: number;
  rows: WorkspaceListRow[];
}

export interface WorkspaceListModel {
  open: WorkspaceListRow[];
  /** Saved and closed rows in a group, under the group's header. */
  groups: WorkspaceListGroup[];
  /** Saved and closed rows in no group. */
  saved: WorkspaceListRow[];
  /** How many saved rows there are before the search, for the first-run state. */
  savedTotal: number;
  /** Nothing matches the search. */
  noMatch: boolean;
}

/** Whether a row matches the search: its name, its story id or its story title. */
export function matchesWorkspace(
  row: Pick<WorkspaceListRow, "name" | "storyId">,
  query: string,
  storyTitle?: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [row.name, row.storyId, storyTitle].some((s) => !!s && s.toLowerCase().includes(q));
}

const byName = (a: WorkspaceListRow, b: WorkspaceListRow) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

export function sortSaved(rows: WorkspaceListRow[], sort: WorkspaceSort): WorkspaceListRow[] {
  return [...rows].sort((a, b) =>
    sort === "name" ? byName(a, b) : b.lastOpenedAtMs - a.lastOpenedAtMs || byName(a, b),
  );
}

const madeByOf = (row: NamedWorkspaceRow): string | undefined =>
  row.createdBy && row.createdBy !== "person" && row.saved && !row.open
    ? row.createdBy.agentSession
    : undefined;

export function buildWorkspaceList(input: {
  named: readonly NamedWorkspaceRow[];
  /** The team's open workspaces, in the strip's order. */
  openWorkspaces: readonly OpenWorkspaceInput[];
  groups: readonly GroupInput[];
  query: string;
  sort: WorkspaceSort;
}): WorkspaceListModel {
  const { named, openWorkspaces, groups, query, sort } = input;
  const namedById = new Map(named.map((n) => [n.id, n]));
  const titles = new Map<string, string>();
  const fromNamed = (n: NamedWorkspaceRow): WorkspaceListRow => ({
    id: n.id,
    name: n.name,
    open: n.open,
    saved: n.saved,
    named: true,
    storyId: n.storyId,
    lastOpenedAtMs: n.lastOpenedAtMs,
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
            saved: true,
            named: false,
            storyId: ws.storyId,
            storyFilePath: ws.storyFilePath,
            lastOpenedAtMs: 0,
          },
    );
  }
  // An open named workspace the strip doesn't hold yet still shows as open, after the rest.
  for (const n of named) if (n.open && !seen.has(n.id)) open.push(fromNamed(n));
  for (const n of named) if (n.open) seen.add(n.id);

  const closed = named.filter((n) => n.saved && !seen.has(n.id)).map(fromNamed);
  const matches = (row: WorkspaceListRow) => matchesWorkspace(row, query, titles.get(row.id));

  const grouped = new Set<string>();
  const listGroups: WorkspaceListGroup[] = [];
  groups.forEach((group, index) => {
    const members = new Set(group.workspaceIds);
    const rows = closed.filter((row) => members.has(row.id) && !grouped.has(row.id));
    for (const row of rows) grouped.add(row.id);
    const shown = sortSaved(rows.filter(matches), sort);
    if (shown.length > 0) listGroups.push({ id: group.id, name: group.name, index, rows: shown });
  });
  const saved = sortSaved(
    closed.filter((row) => !grouped.has(row.id) && matches(row)),
    sort,
  );
  const shownOpen = open.filter(matches);
  const searching = query.trim() !== "";
  return {
    open: shownOpen,
    groups: listGroups,
    saved,
    savedTotal: closed.length,
    noMatch: searching && shownOpen.length === 0 && saved.length === 0 && listGroups.length === 0,
  };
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

/** "Mon", "yesterday", "28 Nov": when the row was last opened. */
export function whenText(ms: number, now = Date.now()): string {
  const day = (t: number) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(ms)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return new Date(ms).toLocaleDateString(undefined, { weekday: "short" });
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
