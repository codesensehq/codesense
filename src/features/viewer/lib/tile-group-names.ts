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
const SEEDS_KEY = "codesense.tile-group-seeds";

type ByScope<T> = Readonly<Record<string, Readonly<Record<string, T>>>>;
type NamesByScope = ByScope<string>;
type LocksByScope = ByScope<true>;
type SeedsByScope = ByScope<string>;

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
  /** Each scope's groups whose default comes from an id they no longer have, by tile id: a
   *  tile its namesake tab left takes its next tab's id, and keeps the default it had. */
  seeds: SeedsByScope;
  /** Names `cell` of `scopeId` `name`; null puts its default back. */
  set(scopeId: string, cell: string, name: string | null): void;
  /** Locks or unlocks `cell` of `scopeId`. */
  lock(scopeId: string, cell: string, on: boolean): void;
  /** Group `from` of `scopeId` is now tile `to` (`TileRename`): its name, lock and default go
   *  with it, and `from` (now the tile of the tab that left) starts with none. */
  rekey(scopeId: string, from: string, to: string): void;
  /** Drops `scopeId`'s kept defaults of tiles not in `cells`: a tile that closed keeps none for
   *  a later tile of its id. */
  keepSeeds(scopeId: string, cells: readonly string[]): void;
}

export const useTileGroupNames = create<TileGroupNamesState>((set) => ({
  byScope: load(STORAGE_KEY),
  locked: load(LOCKS_KEY),
  seeds: load(SEEDS_KEY),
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
  rekey: (scopeId, from, to) =>
    set((s) => {
      if (from === to) return s;
      const moved = <T>(by: ByScope<T>, value: T | undefined) =>
        withEntry(withEntry(by, scopeId, from, null), scopeId, to, value ?? null);
      const byScope = moved(s.byScope, s.byScope[scopeId]?.[from]);
      const locked = moved(s.locked, s.locked[scopeId]?.[from]);
      // Back to the id it came from, a group needs no kept default.
      const seed = s.seeds[scopeId]?.[from] ?? from;
      const seeds = moved(s.seeds, seed === to ? undefined : seed);
      save(STORAGE_KEY, byScope);
      save(LOCKS_KEY, locked);
      save(SEEDS_KEY, seeds);
      return { byScope, locked, seeds };
    }),
  keepSeeds: (scopeId, cells) =>
    set((s) => {
      const own = s.seeds[scopeId];
      const live = new Set(cells);
      const gone = own ? Object.keys(own).filter((cell) => !live.has(cell)) : [];
      if (gone.length === 0) return s;
      const seeds = gone.reduce((by, cell) => withEntry(by, scopeId, cell, null), s.seeds);
      save(SEEDS_KEY, seeds);
      return { seeds };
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

/** What a group's default name comes from: its tile id, which no tab opening in it changes, or
 *  the id it had before its namesake tab left (`rekey`). A group opened from a terminal has that
 *  terminal's session for its id, so it reads as its tab does. */
export function groupSeedOf(cell: string, scopeId?: string): string {
  return (scopeId && useTileGroupNames.getState().seeds[scopeId]?.[cell]) || cell;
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
export function groupHeaderName(
  cell: string,
  named: string | null | undefined,
  scopeId?: string,
): string {
  return named ?? defaultGroupName(groupSeedOf(cell, scopeId), new Set());
}

/**
 * The names of `cells`, in order, for scope `scopeId`: a rename, else the default made unique
 * among the renames, the names `taken` (the minimized groups') and the defaults before it. A
 * group whose namesake tab left (a kept seed) takes its default first, so it keeps its name and
 * the tile that tab made gets the next one.
 * `defaultOf` gives a group a default of its own (a workspace's tile: its workspace's name), made
 * unique the same way.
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
  const kept = useTileGroupNames.getState().seeds[scopeId] ?? {};
  const first = [...cells].sort((a, b) => Number(b in kept) - Number(a in kept));
  const named = new Map<string, string>();
  for (const cell of first) {
    let name = own[cell];
    if (name === undefined) {
      // A group of its own default (a workspace's tile: its workspace's name) is made unique as
      // any default is: two workspaces of one name read as it and "it #2".
      const given = defaultOf(cell);
      name =
        given === undefined
          ? defaultGroupName(groupSeedOf(cell, scopeId), used)
          : unique(given, used);
      used.add(name);
    }
    named.set(cell, name);
  }
  return new Map(cells.map((cell) => [cell, named.get(cell)!]));
}

/** `name`, else `name #2`, `name #3`, … until none of `taken`. */
function unique(name: string, taken: ReadonlySet<string>): string {
  let next = name;
  for (let n = 2; taken.has(next); n += 1) next = `${name} #${n}`;
  return next;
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
