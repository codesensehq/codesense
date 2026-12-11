// SPDX-License-Identifier: MIT
/**
 * The messages of the person's Inbox threads that were sent or shown at an agent's cursor (C4):
 * the Inbox marks them "at the cursor", so one conversation in two windows says where each line
 * was read or written. Kept by team and message id in local storage, newest last, a few hundred a
 * team.
 */
import { create } from "zustand";

const STORAGE_KEY = "codesense.at-cursor";
/** How many marked messages a team keeps. */
const KEPT = 500;

type Team = { org: string; team: string };
type IdsByTeam = Readonly<Record<string, readonly number[]>>;

const teamKeyOf = (team: Team) => `${team.org}:${team.team}`;

function load(): IdsByTeam {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as IdsByTeam) : {};
  } catch {
    return {};
  }
}

function save(byTeam: IdsByTeam): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(byTeam));
  } catch {
    // Marks stay for this run.
  }
}

interface AtCursorState {
  byTeam: IdsByTeam;
  mark(team: Team, id: number): void;
}

export const useAtCursorStore = create<AtCursorState>((set) => ({
  byTeam: load(),
  mark: (team, id) =>
    set((s) => {
      const key = teamKeyOf(team);
      const ids = s.byTeam[key] ?? [];
      if (ids.includes(id)) return s;
      const byTeam = { ...s.byTeam, [key]: [...ids, id].slice(-KEPT) };
      save(byTeam);
      return { byTeam };
    }),
}));

/** Marks message `id` of `team` as sent or shown at the cursor. A stored message only: id > 0. */
export function markAtCursor(team: Team | null | undefined, id: number): void {
  if (!team || !team.org || id <= 0) return;
  useAtCursorStore.getState().mark(team, id);
}

/** Whether message `id` of `team` was sent or shown at the cursor. */
export function useIsAtCursor(team: Team, id: number): boolean {
  return useAtCursorStore((s) => s.byTeam[teamKeyOf(team)]?.includes(id) ?? false);
}

/** Tests: no message marked. */
export function resetAtCursorForTests(): void {
  useAtCursorStore.setState({ byTeam: {} });
}
