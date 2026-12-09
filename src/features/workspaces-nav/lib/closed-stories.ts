// SPDX-License-Identifier: MIT
/**
 * The story workspaces closed from the Workspaces list, per team, so their rows stay in the
 * list's Closed section (and under their parents) after their agents stop, and a click reopens
 * them. A named workspace keeps its own record and needs none; a story's workspace has none of
 * its own once closed. An entry goes when the workspace opens again. Kept in this browser's
 * storage, newest first, at most {@link MAX} per team; a missing or unreadable store is empty.
 */
import { create } from "zustand";

export interface ClosedStory {
  id: string;
  name: string;
  storyId: string;
  storyFilePath?: string;
  closedAtMs: number;
}

const KEY = "codesense.workspaces-closed-stories";
const MAX = 50;

type ByTeam = Readonly<Record<string, readonly ClosedStory[]>>;

function load(): ByTeam {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as ByTeam) : {};
  } catch {
    return {};
  }
}

function save(byTeam: ByTeam): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(byTeam));
  } catch {
    // Not kept; the rows still show for this window.
  }
}

export const useClosedStories = create<{ byTeam: ByTeam }>(() => ({ byTeam: load() }));

function update(teamKey: string, next: (list: readonly ClosedStory[]) => readonly ClosedStory[]) {
  const byTeam = useClosedStories.getState().byTeam;
  const list = next(byTeam[teamKey] ?? []);
  const updated = { ...byTeam, [teamKey]: list };
  useClosedStories.setState({ byTeam: updated });
  save(updated);
}

/** Records that story workspace `entry` closed. */
export function rememberClosedStory(teamKey: string, entry: ClosedStory): void {
  update(teamKey, (list) => [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, MAX));
}

/** Drops the entries whose workspaces are open again. */
export function forgetReopenedStories(teamKey: string, openIds: ReadonlySet<string>): void {
  const list = useClosedStories.getState().byTeam[teamKey] ?? [];
  if (!list.some((e) => openIds.has(e.id))) return;
  update(teamKey, (current) => current.filter((e) => !openIds.has(e.id)));
}

/** Forgets every entry, for tests. */
export function resetClosedStoriesForTests(): void {
  useClosedStories.setState({ byTeam: {} });
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Nothing to clear.
  }
}
