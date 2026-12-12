// SPDX-License-Identifier: MIT
// ---------------------------------------------------------------------------
// The layout undo stack: every tile op that changes a workspace's (or a group's) layout calls
// `recordLayoutChange` once, with the layout before and after, and the person's or an agent's
// undo and redo walk those steps back and forth. Pure session data over plain snapshots: the kit
// imports no store, so the viewer store applies the snapshot `undoLayoutChange` and
// `redoLayoutChange` return. A step holds the tree and each tile's tab list, never a tab's content
// or unsaved text, and is never persisted.
// ---------------------------------------------------------------------------

import type { MosaicNode } from "./mosaic-tree";
import type { TileViewMode } from "./tile-view-zoom";

/** A workspace's or a group's layout at one moment: plain data, no tab content. */
export interface LayoutSnapshot {
  /** The workspace or group the layout belongs to; each key has its own steps. */
  key: string;
  tree: MosaicNode | null;
  /** Each tile's tab ids in order, by tile (leaf) id. */
  tabs: Readonly<Record<string, readonly string[]>>;
  /** The names a person or an agent gave tiles, by tile (leaf) id; a tile never renamed has none. */
  names?: Readonly<Record<string, string>>;
  /** The tile shown expanded, full width or full height, when one is. */
  view?: LayoutView | null;
  /** The workspace active over this layout, set only by a step that moved it (a workspace
   *  tile's close moves it to the tile beside): undo and redo make it active again. Null for
   *  none, as after the last workspace tile on screen closed. Not part of what makes two
   *  snapshots the same layout. */
  active?: string | null;
  /** Which workspace each pane shows (slot area id → workspace key), for a team's foreground:
   *  opening a workspace in a pane, or closing one, is a step too. */
  areas?: Readonly<Record<string, string>>;
  /** On a step's `after`: the tile the step renamed (its namesake tab left), so undo and redo
   *  move the group's name, lock and default back and forth with it. Not part of what makes two
   *  snapshots the same layout. */
  renamed?: { from: string; to: string };
}

/** A tile's view: the cell and how it is expanded, the tiles it hides still in the tree. */
export interface LayoutView {
  cell: string;
  mode: TileViewMode;
}

/** Who made a layout change: the person, or an agent by its id. */
export type LayoutActor = { kind: "person" } | { kind: "agent"; id: string };

/** One recorded change. */
export interface LayoutStep {
  before: LayoutSnapshot;
  after: LayoutSnapshot;
  by: LayoutActor;
}

/** The most steps a key keeps; recording one more drops the oldest. */
export const LAYOUT_UNDO_LIMIT = 50;

interface KeySteps {
  undo: LayoutStep[];
  redo: LayoutStep[];
}

const steps = new Map<string, KeySteps>();

/** Two size lists that differ by no more than float noise. */
const sameSizes = (a: readonly number[], b: readonly number[]) =>
  a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

/** Whether two trees are the same layout: same shape and ids, sizes within float noise. */
export function sameTree(a: MosaicNode | null, b: MosaicNode | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.kind === "leaf" || b.kind === "leaf")
    return a.kind === "leaf" && b.kind === "leaf" && a.id === b.id;
  return (
    a.axis === b.axis &&
    a.children.length === b.children.length &&
    sameSizes(a.sizes, b.sizes) &&
    a.children.every((child, i) => sameTree(child, b.children[i]))
  );
}

function sameTabs(a: LayoutSnapshot["tabs"], b: LayoutSnapshot["tabs"]): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((tile) => {
    const x = a[tile];
    const y = b[tile];
    return y !== undefined && x.length === y.length && x.every((tab, i) => tab === y[i]);
  });
}

function sameNames(a: LayoutSnapshot["names"], b: LayoutSnapshot["names"]): boolean {
  const x = a ?? {};
  const y = b ?? {};
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((tile) => x[tile] === y[tile]);
}

/** Whether two views are the same: none, or the same cell expanded the same way. */
export function sameView(a?: LayoutView | null, b?: LayoutView | null): boolean {
  return (a?.cell ?? null) === (b?.cell ?? null) && (a?.mode ?? null) === (b?.mode ?? null);
}

/** Whether two snapshots show the same workspace in each pane. */
export function sameAreas(a: LayoutSnapshot["areas"], b: LayoutSnapshot["areas"]): boolean {
  return sameNames(a, b);
}

/** Whether two snapshots are the same layout: same key, tree (sizes within float noise), tabs,
 *  names, view and panes. */
function sameLayout(a: LayoutSnapshot, b: LayoutSnapshot): boolean {
  return (
    a.key === b.key &&
    sameTree(a.tree, b.tree) &&
    sameTabs(a.tabs, b.tabs) &&
    sameNames(a.names, b.names) &&
    sameView(a.view, b.view) &&
    sameAreas(a.areas, b.areas)
  );
}

function copyTree(node: MosaicNode | null): MosaicNode | null {
  if (!node) return null;
  if (node.kind === "leaf") return { kind: "leaf", id: node.id };
  return {
    kind: "split",
    axis: node.axis,
    children: node.children.map((child) => copyTree(child)!),
    sizes: [...node.sizes],
  };
}

/** A copy holding only the snapshot's own fields, so no content a caller passed rides along. */
function copySnapshot(s: LayoutSnapshot): LayoutSnapshot {
  const tabs: Record<string, readonly string[]> = {};
  for (const [tile, list] of Object.entries(s.tabs)) tabs[tile] = [...list];
  const names = s.names && Object.keys(s.names).length > 0 ? { names: { ...s.names } } : {};
  const view = s.view ? { view: { cell: s.view.cell, mode: s.view.mode } } : {};
  const active = s.active !== undefined ? { active: s.active } : {};
  const areas = s.areas && Object.keys(s.areas).length > 0 ? { areas: { ...s.areas } } : {};
  const renamed = s.renamed ? { renamed: { ...s.renamed } } : {};
  return {
    key: s.key,
    tree: copyTree(s.tree),
    tabs,
    ...names,
    ...view,
    ...active,
    ...areas,
    ...renamed,
  };
}

/**
 * Record one layout change by `by`. Every layout op calls this once (the op, never its entry
 * point, so a drop and a key reaching the same op record once). An op whose `before` and `after`
 * are the same layout records nothing. A new step clears the key's redo steps. Returns whether a
 * step was recorded.
 */
export function recordLayoutChange(
  before: LayoutSnapshot,
  after: LayoutSnapshot,
  by: LayoutActor,
): boolean {
  if (before.key !== after.key)
    throw new Error(`a layout change spans two keys: ${before.key} and ${after.key}`);
  if (sameLayout(before, after)) return false;
  let entry = steps.get(before.key);
  if (!entry) {
    entry = { undo: [], redo: [] };
    steps.set(before.key, entry);
  }
  entry.undo.push({
    before: copySnapshot(before),
    after: copySnapshot(after),
    by: by.kind === "agent" ? { kind: "agent", id: by.id } : { kind: "person" },
  });
  if (entry.undo.length > LAYOUT_UNDO_LIMIT) entry.undo.shift();
  entry.redo = [];
  return true;
}

/** The step `undoLayoutChange` would undo for `key`, or null. */
export function nextLayoutUndo(key: string): LayoutStep | null {
  return steps.get(key)?.undo.at(-1) ?? null;
}

/** The step `redoLayoutChange` would redo for `key`, or null. */
export function nextLayoutRedo(key: string): LayoutStep | null {
  return steps.get(key)?.redo.at(-1) ?? null;
}

/**
 * Undo the last step of `current.key` and return the layout to apply, or null when there is
 * nothing to undo. The step applies only while `current` is still the layout it left: when the
 * layout drifted (a change nobody recorded, such as a file tab opened in a tile), the key's steps
 * are cleared and nothing is applied, so an undo never closes a live tab or brings back a closed
 * one.
 */
export function undoLayoutChange(current: LayoutSnapshot): LayoutSnapshot | null {
  return walk(current, "undo");
}

/** Redo the last undone step of `current.key`, under the same rule against the step's `before`. */
export function redoLayoutChange(current: LayoutSnapshot): LayoutSnapshot | null {
  return walk(current, "redo");
}

function walk(current: LayoutSnapshot, direction: "undo" | "redo"): LayoutSnapshot | null {
  const entry = steps.get(current.key);
  const step = entry?.[direction].at(-1);
  if (!entry || !step) return null;
  const from = direction === "undo" ? step.after : step.before;
  if (!sameLayout(current, from)) {
    steps.delete(current.key);
    return null;
  }
  entry[direction].pop();
  entry[direction === "undo" ? "redo" : "undo"].push(step);
  return copySnapshot(direction === "undo" ? step.before : step.after);
}

/** What a change nobody recorded did to the tabs, the tiles staying as they were: keys that went
 *  (`gone`), keys that took another's place (`swapped`), keys that came, each into a tile at a
 *  place (`came`, by place). */
interface TabEdit {
  gone: ReadonlySet<string>;
  swapped: ReadonlyMap<string, string>;
  came: ReadonlyArray<{ tile: string; key: string; at: number }>;
}

/** `before` to `after` as a tab edit, or null for any other change: the tree, the names, the
 *  view or the panes changed, or a tile's tabs moved among themselves. Tabs are kept by tile, so
 *  the same tree means the same tiles. */
function tabEditOf(before: LayoutSnapshot, after: LayoutSnapshot): TabEdit | null {
  if (!sameTree(before.tree, after.tree)) return null;
  if (!sameNames(before.names, after.names) || !sameView(before.view, after.view)) return null;
  if (!sameAreas(before.areas, after.areas)) return null;
  const held = (snapshot: LayoutSnapshot) => new Set(Object.values(snapshot.tabs).flat());
  const was = held(before);
  const now = held(after);
  const gone = new Set<string>();
  const swapped = new Map<string, string>();
  const came: Array<{ tile: string; key: string; at: number }> = [];
  for (const [tile, from] of Object.entries(before.tabs)) {
    const to = after.tabs[tile];
    // A key in its place that changed for one new to the tiles is that key's swap (a page change).
    if (from.length === to.length) {
      for (const [i, key] of from.entries())
        if (to[i] !== key && !now.has(key) && !was.has(to[i])) swapped.set(key, to[i]);
    }
    for (const key of from) if (!now.has(key) && !swapped.has(key)) gone.add(key);
  }
  const swappedIn = new Set(swapped.values());
  for (const [tile, to] of Object.entries(after.tabs))
    to.forEach((key, at) => {
      if (!was.has(key) && !swappedIn.has(key)) came.push({ tile, key, at });
    });
  // What stayed keeps its order in each tile: anything else is a move among them.
  const cameIn = new Set(came.map((c) => c.key));
  for (const [tile, from] of Object.entries(before.tabs)) {
    const a = from.map((key) => swapped.get(key) ?? key).filter((key) => !gone.has(key));
    const b = after.tabs[tile].filter((key) => !cameIn.has(key));
    if (a.length !== b.length || a.some((key, i) => key !== b[i])) return null;
  }
  return { gone, swapped, came: came.sort((x, y) => x.at - y.at) };
}

/** `snapshot` with `edit` made to its tabs, or null when it can't take it: a key that went
 *  names one of its tiles (the tile would lose the tab it is named for), a tile it would empty,
 *  or a tile it lacks for a key that came. A swap to a key it already holds is that key going. */
function withTabEdit(snapshot: LayoutSnapshot, edit: TabEdit): LayoutSnapshot | null {
  const tiles = Object.keys(snapshot.tabs);
  if (tiles.some((tile) => edit.gone.has(tile))) return null;
  const holds = new Set(Object.values(snapshot.tabs).flat());
  const tabs: Record<string, string[]> = {};
  for (const tile of tiles) {
    tabs[tile] = snapshot.tabs[tile].flatMap((key) => {
      if (edit.gone.has(key)) return [];
      const to = edit.swapped.get(key);
      if (to === undefined) return [key];
      return holds.has(to) ? [] : [to];
    });
    if (tabs[tile].length === 0) return null;
  }
  const held = new Set(Object.values(tabs).flat());
  for (const { tile, key, at } of edit.came) {
    if (held.has(key)) continue;
    const list = tabs[tile];
    if (!list) return null;
    list.splice(Math.min(at, list.length), 0, key);
    held.add(key);
  }
  return { ...snapshot, tabs };
}

/**
 * Carries `before.key`'s steps over a change nobody recorded, from `before` to `after` (a page
 * changing in place, a shell's tab ending, a tab moving to another window or workspace): each
 * step takes the same edit, so the next undo still finds the layout it left, and no undo brings
 * back a tab that went or closes one that came. A change that is not only to the tabs (the tree,
 * a name, the view moved), or one a step can't take, clears the key's steps as before.
 */
export function rebaseLayoutUndo(before: LayoutSnapshot, after: LayoutSnapshot): void {
  const entry = steps.get(before.key);
  if (!entry || sameLayout(before, after)) return;
  const edit = tabEditOf(before, after);
  const carry = (step: LayoutStep): LayoutStep | null => {
    const b = edit && withTabEdit(step.before, edit);
    const a = edit && withTabEdit(step.after, edit);
    return b && a ? { ...step, before: b, after: a } : null;
  };
  const undo = entry.undo.map(carry);
  const redo = entry.redo.map(carry);
  if (undo.some((s) => s === null) || redo.some((s) => s === null)) {
    steps.delete(before.key);
    return;
  }
  // A step the edit made a no-op changes nothing to undo: it goes.
  const real = (list: (LayoutStep | null)[]) =>
    (list as LayoutStep[]).filter((step) => !sameLayout(step.before, step.after));
  steps.set(before.key, { undo: real(undo), redo: real(redo) });
}

/** Forget every key's steps, so each test starts empty. */
export function resetLayoutUndoForTests(): void {
  steps.clear();
}
