// SPDX-License-Identifier: MIT
/**
 * The group files the store can't read, per org, from the host's `groups` index: a row with
 * `unreadable` is a file the store lists as "can't be read" and refuses to write. The window keeps
 * what it shows for such a file; the group menu lists its group as can't be read, with Open file.
 *
 * Only an org whose set changes is replaced, so a rev bump elsewhere re-renders no row.
 */
import { create } from "zustand";

/** The wording the store gives a file it can't read. */
export const CANT_BE_READ = "can't be read";

interface UnreadableState {
  byOrg: Record<string, ReadonlySet<string>>;
}

const useUnreadableStore = create<UnreadableState>(() => ({ byOrg: {} }));

/** Takes `org`'s index rows: the ids of the files it can't read. */
export function setUnreadableGroupFiles(
  org: string,
  rows: readonly ({ id: string } & Record<string, unknown>)[],
): void {
  const ids = new Set(rows.filter((row) => "unreadable" in row).map((row) => row.id));
  const known = useUnreadableStore.getState().byOrg[org];
  if (known ? sameSet(known, ids) : ids.size === 0) return;
  useUnreadableStore.setState((s) => ({ byOrg: { ...s.byOrg, [org]: ids } }));
}

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** Whether file `id` of `org` can't be read, read now. */
export function isUnreadableGroupFile(org: string, id: string): boolean {
  return useUnreadableStore.getState().byOrg[org]?.has(id) === true;
}

/** Whether file `id` of `org` can't be read; false while `file` is null. */
export function useUnreadableGroupFile(file: { org: string; id: string } | null): boolean {
  return useUnreadableStore((s) => (file ? s.byOrg[file.org]?.has(file.id) === true : false));
}

export function resetUnreadableGroupFilesForTests(): void {
  useUnreadableStore.setState({ byOrg: {} });
}
