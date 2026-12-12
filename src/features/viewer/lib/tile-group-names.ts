// SPDX-License-Identifier: MIT
/**
 * The names of tile groups. A group (a tile of tabs, or a single view) is named like a new
 * terminal tab unless a person or an agent renamed it: the name is
 * `memorableNameFromString(seed)`, the seed being the group's tile id, so tabs opening in it, or
 * switching, never rename it. (Its id does change when the tab it was opened from leaves it:
 * `tile-keys.ts` gives the tile its next tab's id.) It is made unique within the scope with `#2`,
 * `#3`, … on the seed. Only a rename is stored, by scope and tile
 * id, so a group never renamed keeps no entry and an empty rename goes back to its default. A
 * minimized group keeps its name on its closed entry (`tile-keys.ts`).
 *
 * A person may also lock a group (only ever by choice, never by the app): a locked group doesn't
 * close, move whole or rename until it is unlocked, while its tabs come and go as in any group.
 * Locks are stored the same way, by scope and tile id.
 */
import { create } from "zustand";

import { memorableNameFromString } from "@/features/viewer/lib/memorable-name";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

/** The longest name, as the group file's closed entry keeps it. */
const GROUP_NAME_MAX = 200;

const STORAGE_KEY = "codesense.tile-group-names";
const LOCKS_KEY = "codesense.tile-group-locks";

type ByScope<T> = Readonly<Record<string, Readonly<Record<string, T>>>>;
type NamesByScope = ByScope<string>;
type LocksByScope = ByScope<true>;

function load<T>(key: string): ByScope<T> {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as ByScope<T>) : {};
  } catch {
    return {};
  }
}

function save<T>(key: string, byScope: ByScope<T>): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(byScope));
  } catch {
    // They stay for this run.
  }
}

/** `byScope` with `cell` of `scopeId` set to `value`, or dropped for null. */
function withEntry<T>(byScope: ByScope<T>, scopeId: string, cell: string, value: T | null) {
  const own = { ...byScope[scopeId] };
  if (value === null) delete own[cell];
  else own[cell] = value;
  return { ...byScope, [scopeId]: own };
}

interface TileGroupNamesState {
  /** Each scope's renamed groups, by tile id. */
  byScope: NamesByScope;
  /** Each scope's locked groups, by tile id. */
  locked: LocksByScope;
  /** Names `cell` of `scopeId` `name`; null puts its default back. */
  set(scopeId: string, cell: string, name: string | null): void;
  /** Locks or unlocks `cell` of `scopeId`. */
  lock(scopeId: string, cell: string, on: boolean): void;
}

export const useTileGroupNames = create<TileGroupNamesState>((set) => ({
  byScope: load(STORAGE_KEY),
  locked: load(LOCKS_KEY),
  set: (scopeId, cell, name) =>
    set((s) => {
      const byScope = withEntry(s.byScope, scopeId, cell, name);
      save(STORAGE_KEY, byScope);
      return { byScope };
    }),
  lock: (scopeId, cell, on) =>
    set((s) => {
      const locked = withEntry<true>(s.locked, scopeId, cell, on ? true : null);
      save(LOCKS_KEY, locked);
      return { locked };
    }),
}));

/** Whether a person locked group `cell` of `scopeId`, read again as locks change. */
export function useGroupLocked(scopeId: string | undefined, cell: string): boolean {
  return useTileGroupNames((s) => !!scopeId && s.locked[scopeId]?.[cell] === true);
}

/** Whether a person locked group `cell` of `scopeId`. */
export function isGroupLocked(scopeId: string, cell: string): boolean {
  return useTileGroupNames.getState().locked[scopeId]?.[cell] === true;
}

/** Why `name`'s group refuses a close, a whole move or a rename while it is locked. */
export const lockedReason = (name: string) => `${name} is locked: unlock it from its ⋯ menu first`;

/** The renames of `cells` in `scopeId`, by tile id. */
export function renamesOf(scopeId: string, cells: readonly string[]): Record<string, string> {
  const own = useTileGroupNames.getState().byScope[scopeId] ?? {};
  const names: Record<string, string> = {};
  for (const cell of cells) if (own[cell] !== undefined) names[cell] = own[cell];
  return names;
}

/** What a group's default name comes from: its tile id, which no tab opening in it changes. A
 *  group opened from a terminal has that terminal's session for its id, so it reads as its tab
 *  does. */
export function groupSeedOf(cell: string): string {
  return cell;
}

/** The seed a group's default came from before its tile id seeded it: its first terminal tab.
 *  A name saved then still reads as a default (`isDefaultGroupName`). */
function firstTerminalOf(tabs: readonly string[]): string | undefined {
  return tabs.find((key) => {
    const kind = tileKindOf(key);
    return kind === "agent" || kind === "shell";
  });
}

/** A group header's name: the one read for it (`named`, a rename or its default), else its own
 *  default, never its shown tab's, so the header holds as tabs come and go. */
export function groupHeaderName(cell: string, named: string | null | undefined): string {
  return named ?? defaultGroupName(groupSeedOf(cell), new Set());
}

/**
 * The names of `cells`, in order, for scope `scopeId`: a rename, else the default made unique
 * among the renames, the names `taken` (the minimized groups') and the defaults before it.
 * `defaultOf` gives a group a default of its own (a workspace's tile: its workspace's name), used
 * as it is.
 */
export function groupNamesOf(
  scopeId: string,
  cells: readonly string[],
  taken: Iterable<string> = [],
  byScope: NamesByScope = useTileGroupNames.getState().byScope,
  defaultOf: (cell: string) => string | undefined = () => undefined,
): Map<string, string> {
  const own = byScope[scopeId] ?? {};
  const used = new Set<string>(taken);
  for (const cell of cells) if (own[cell] !== undefined) used.add(own[cell]);
  const names = new Map<string, string>();
  for (const cell of cells) {
    let name = own[cell] ?? defaultOf(cell);
    if (name === undefined) {
      name = defaultGroupName(groupSeedOf(cell), used);
      used.add(name);
    }
    names.set(cell, name);
  }
  return names;
}

/** The default name of a group seeded by `seed` (see `groupSeedOf`): its memorable name, with
 *  `#2`, `#3`, … on the seed until none of `taken`. */
export function defaultGroupName(seed: string, taken: ReadonlySet<string>): string {
  let name = memorableNameFromString(seed);
  for (let n = 2; taken.has(name); n += 1) name = memorableNameFromString(`${seed}#${n}`);
  return name;
}

/** Why `name` is not a group's name, or null. */
export function tileGroupNameProblem(name: string): string | null {
  return [...name].length > GROUP_NAME_MAX
    ? `A group's name is at most ${GROUP_NAME_MAX} characters`
    : null;
}

/** Whether `name` is what `cell`'s default gives, with `tabs` its tabs: a memorable name of its
 *  tile id, or of its first terminal's session (the seed before), or one made unique. */
export function isDefaultGroupName(
  cell: string,
  name: string,
  tabs: readonly string[] = [],
): boolean {
  return [cell, firstTerminalOf(tabs) ?? cell].some((base) =>
    [base, ...Array.from({ length: 19 }, (_, i) => `${base}#${i + 2}`)].some(
      (seed) => memorableNameFromString(seed) === name,
    ),
  );
}

/** The id a rename request (`requestTabRename`) names for the group of tile `cell`: the tab bar
 *  that shows the tile takes it and opens the group's name edit. */
export const groupRequestIdOf = (cell: string) => `group:${cell}`;
