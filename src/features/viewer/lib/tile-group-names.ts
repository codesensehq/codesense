// SPDX-License-Identifier: MIT
/**
 * The names of tile groups. A group (a tile of tabs, or a single view) is named by its tile id
 * unless a person or an agent renamed it: the name is `memorableNameFromString(tileId)`, made
 * unique within the scope with `#2`, `#3`, … on the id. Only a rename is stored, by scope and tile
 * id, so a group never renamed keeps no entry and an empty rename goes back to its default. A
 * minimized group keeps its name on its closed entry (`tile-keys.ts`).
 */
import { create } from "zustand";

import { memorableNameFromString } from "@/features/viewer/lib/memorable-name";

/** The longest name, as the group file's closed entry keeps it. */
export const GROUP_NAME_MAX = 200;

const STORAGE_KEY = "codesense.tile-group-names";

type NamesByScope = Readonly<Record<string, Readonly<Record<string, string>>>>;

function load(): NamesByScope {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? (parsed as NamesByScope) : {};
  } catch {
    return {};
  }
}

interface TileGroupNamesState {
  /** Each scope's renamed groups, by tile id. */
  byScope: NamesByScope;
  /** Names `cell` of `scopeId` `name`; null puts its default back. */
  set(scopeId: string, cell: string, name: string | null): void;
}

function save(byScope: NamesByScope): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(byScope));
  } catch {
    // Names stay for this run.
  }
}

export const useTileGroupNames = create<TileGroupNamesState>((set) => ({
  byScope: load(),
  set: (scopeId, cell, name) =>
    set((s) => {
      const own = { ...s.byScope[scopeId] };
      if (name === null) delete own[cell];
      else own[cell] = name;
      const byScope = { ...s.byScope, [scopeId]: own };
      save(byScope);
      return { byScope };
    }),
}));

/** The renames of `cells` in `scopeId`, by tile id. */
export function renamesOf(scopeId: string, cells: readonly string[]): Record<string, string> {
  const own = useTileGroupNames.getState().byScope[scopeId] ?? {};
  const names: Record<string, string> = {};
  for (const cell of cells) if (own[cell] !== undefined) names[cell] = own[cell];
  return names;
}

/**
 * The names of `cells`, in order, for scope `scopeId`: a rename, else the default made unique
 * among the renames, the names `taken` (the minimized groups') and the defaults before it.
 */
export function groupNamesOf(
  scopeId: string,
  cells: readonly string[],
  taken: Iterable<string> = [],
  byScope: NamesByScope = useTileGroupNames.getState().byScope,
): Map<string, string> {
  const own = byScope[scopeId] ?? {};
  const used = new Set<string>(taken);
  for (const cell of cells) if (own[cell] !== undefined) used.add(own[cell]);
  const names = new Map<string, string>();
  for (const cell of cells) {
    let name = own[cell];
    if (name === undefined) {
      name = defaultGroupName(cell, used);
      used.add(name);
    }
    names.set(cell, name);
  }
  return names;
}

/** `cell`'s default name: its memorable name, with `#2`, `#3`, … on the id until none of `taken`. */
export function defaultGroupName(cell: string, taken: ReadonlySet<string>): string {
  let name = memorableNameFromString(cell);
  for (let n = 2; taken.has(name); n += 1) name = memorableNameFromString(`${cell}#${n}`);
  return name;
}

/** Why `name` is not a group's name, or null. */
export function tileGroupNameProblem(name: string): string | null {
  return [...name].length > GROUP_NAME_MAX
    ? `A group's name is at most ${GROUP_NAME_MAX} characters`
    : null;
}

/** Whether `name` is what `cell`'s default gives: its memorable name, or one made unique. */
export function isDefaultGroupName(cell: string, name: string): boolean {
  const seeds = [cell, ...Array.from({ length: 19 }, (_, i) => `${cell}#${i + 2}`)];
  return seeds.some((seed) => memorableNameFromString(seed) === name);
}

/** The id a rename request (`requestTabRename`) names for the group of tile `cell`: the tab bar
 *  that shows the tile takes it and opens the group's name edit. */
export const groupRequestIdOf = (cell: string) => `group:${cell}`;
