// SPDX-License-Identifier: MIT
/**
 * The names of tile groups. A group (a tile of tabs, or a single view) is named like a new
 * terminal tab unless a person or an agent renamed it: the name is
 * `memorableNameFromString(seed)`, the seed being the session of the group's first terminal tab
 * (so the group reads as that tab does), else its tile id. It is made unique within the scope
 * with `#2`, `#3`, … on the seed. Only a rename is stored, by scope and tile
 * id, so a group never renamed keeps no entry and an empty rename goes back to its default. A
 * minimized group keeps its name on its closed entry (`tile-keys.ts`).
 */
import { create } from "zustand";

import { memorableNameFromString } from "@/features/viewer/lib/memorable-name";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

/** The longest name, as the group file's closed entry keeps it. */
const GROUP_NAME_MAX = 200;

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

/** The session a group's default name comes from: its first terminal tab (a new terminal tab is
 *  named from its session), else the tile's own id. It is the first, not the shown, tab, so the
 *  name doesn't change as the person switches tabs. */
export function groupSeedOf(cell: string, tabs: readonly string[] = []): string {
  return (
    tabs.find((key) => {
      const kind = tileKindOf(key);
      return kind === "agent" || kind === "shell";
    }) ?? cell
  );
}

/**
 * The names of `cells`, in order, for scope `scopeId`: a rename, else the default made unique
 * among the renames, the names `taken` (the minimized groups') and the defaults before it.
 * `tabsOf` gives a cell's tabs, whose first terminal seeds its default; `defaultOf` gives a group
 * a default of its own (a workspace's tile: its workspace's name), used as it is.
 */
export function groupNamesOf(
  scopeId: string,
  cells: readonly string[],
  taken: Iterable<string> = [],
  byScope: NamesByScope = useTileGroupNames.getState().byScope,
  tabsOf: (cell: string) => readonly string[] | undefined = () => undefined,
  defaultOf: (cell: string) => string | undefined = () => undefined,
): Map<string, string> {
  const own = byScope[scopeId] ?? {};
  const used = new Set<string>(taken);
  for (const cell of cells) if (own[cell] !== undefined) used.add(own[cell]);
  const names = new Map<string, string>();
  for (const cell of cells) {
    let name = own[cell] ?? defaultOf(cell);
    if (name === undefined) {
      name = defaultGroupName(groupSeedOf(cell, tabsOf(cell)), used);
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
 *  seed (the tile id, or its first terminal's session), or one made unique. */
export function isDefaultGroupName(
  cell: string,
  name: string,
  tabs: readonly string[] = [],
): boolean {
  return [cell, groupSeedOf(cell, tabs)].some((base) =>
    [base, ...Array.from({ length: 19 }, (_, i) => `${base}#${i + 2}`)].some(
      (seed) => memorableNameFromString(seed) === name,
    ),
  );
}

/** The id a rename request (`requestTabRename`) names for the group of tile `cell`: the tab bar
 *  that shows the tile takes it and opens the group's name edit. */
export const groupRequestIdOf = (cell: string) => `group:${cell}`;
