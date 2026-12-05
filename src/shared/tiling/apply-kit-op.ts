// SPDX-License-Identifier: MIT
/**
 * Checking and running a kit op (`kit-op.ts`) on a tree. `kitOpProblem` and `applyKitOp` are
 * the twins of `parse_op` and `apply` in `src-tauri/src/groups/ops.rs`, and both sides read the
 * one table `tests/fixtures/kit-ops.json`, so a window and the group store compute the same
 * tree from the same op.
 *
 * An op that can't run (its leaf or split is gone, or the leaf it adds is already placed)
 * returns `KIT_OP_FAILED`. Closing a leaf that is gone and placing one already there succeed and
 * change nothing. `applyClosed` is the twin of `apply_closed`: what an op does to the closed list.
 * A `tabs` op leaves the tree as it is: the window's tree holds no tabs. Like a close, it runs on a
 * leaf that is gone as nothing.
 */
import type { KitOp } from "./kit-op";
import {
  appendLeaf,
  evenSizes,
  findLeafPath,
  moveLeaf,
  pruneLeaf,
  pruneLeafToNeighbour,
  replaceLeafWorkspaceId,
  restoreLeaf,
  setNodeSizes,
  splitAt,
  swapLeaves,
  type MosaicNode,
} from "./mosaic-tree";
import { isMinimizedEntry, type ClosedEntry } from "./tile-keys";

/** The result of an op that can't run on the tree it was given. */
export const KIT_OP_FAILED = Symbol("kit op failed");

const PATH_MAX = 64;
const INDEX_MAX = 4096;

/** How many closes a file keeps; the store's `CLOSED_KEPT`, both pinned by the table. */
export const CLOSED_KEPT = 20;

/** The keys each op holds besides `op`: required, then optional. */
const KEYS: Record<KitOp["op"], [string[], string[]]> = {
  place: [["leafId"], []],
  close: [["leafId"], []],
  closeToNeighbour: [["leafId"], []],
  pin: [["leafId"], []],
  unpin: [["leafId"], []],
  splitAt: [["targetLeafId", "axis", "side", "leafId"], []],
  move: [["leafId", "target"], []],
  resize: [["path", "sizes"], []],
  swap: [["a", "b"], []],
  evenOut: [[], ["path"]],
  replace: [["from", "to"], []],
  remember: [["entry"], []],
  forget: [["entry"], []],
  reopen: [["entry", "leafId"], []],
  tabs: [["leafId", "tabs", "active"], []],
};

const isRef = (v: unknown) => typeof v === "string" && v !== "";
const isAxis = (v: unknown) => v === "row" || v === "column";
const isSide = (v: unknown) => v === "before" || v === "after";
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isPath = (v: unknown) =>
  Array.isArray(v) &&
  v.length <= PATH_MAX &&
  v.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= INDEX_MAX);
const isSizes = (v: unknown) =>
  Array.isArray(v) &&
  v.length >= 2 &&
  v.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);
const isIndex = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= INDEX_MAX;
const hasKeys = (
  v: unknown,
  keys: string[],
  optional: string[] = [],
): v is Record<string, unknown> =>
  isRecord(v) &&
  keys.every((k) => Object.hasOwn(v, k)) &&
  Object.keys(v).every((k) => keys.includes(k) || optional.includes(k));

/** Why `place` is not a closed tile's place: its split's path, its index, axis and sizes. */
function placeProblem(place: unknown): string | null {
  if (!hasKeys(place, ["parent", "index", "axis", "sizes"])) {
    return '"place" holds parent, index, axis, sizes';
  }
  if (!isPath(place.parent)) return '"parent" is a list of at most 64 indexes';
  if (!isAxis(place.axis)) return '"axis" is "row" or "column"';
  if (!isSizes(place.sizes)) return '"sizes" is a list of two or more sizes';
  if (!isIndex(place.index) || (place.index as number) >= (place.sizes as number[]).length) {
    return 'a place\'s "index" is one of its sizes';
  }
  return null;
}

/** Why `entry` is not a closed entry; the twin of `entry_at`. */
function entryProblem(entry: unknown): string | null {
  const kind = isRecord(entry) ? entry.kind : undefined;
  if (kind === "tab") {
    if (!hasKeys(entry, ["kind", "tileKey", "index", "tab"])) {
      return "a closed tab holds kind, tileKey, index, tab";
    }
    if (!isRef(entry.tileKey) || !isRef(entry.tab)) return "a closed tab's refs are non-empty";
    return isIndex(entry.index) ? null : '"index" is a whole number from 0 to 4096';
  }
  if (kind !== "tile") return '"entry" is a closed tile or tab';
  if (!hasKeys(entry, ["kind", "tileKey", "tabs", "active", "place"], ["minimized", "name"])) {
    return "a closed tile holds kind, tileKey, tabs, active, place";
  }
  if (Object.hasOwn(entry, "minimized") && entry.minimized !== true) return '"minimized" is true';
  if (
    Object.hasOwn(entry, "name") &&
    !(typeof entry.name === "string" && entry.name !== "" && [...entry.name].length <= 200)
  ) {
    return '"name" is text of 1 to 200 characters';
  }
  const { tabs } = entry;
  if (!Array.isArray(tabs) || tabs.length === 0 || tabs.length > INDEX_MAX || !tabs.every(isRef)) {
    return '"tabs" is a list of one or more tile refs';
  }
  if (new Set(tabs).size !== tabs.length) return '"tabs" lists each ref once';
  if (!isRef(entry.tileKey) || !isRef(entry.active)) return "a closed tile's refs are non-empty";
  if (!tabs.includes(entry.active)) return '"active" is one of "tabs"';
  return entry.place === null ? null : placeProblem(entry.place);
}

/** Why `tabs` and `active` are not a tile's tabs and the one it shows: up to 4096 refs listed
 *  once with `active` among them, or none with an empty `active`; the twin of `tabs_at`. */
function tabsProblem(tabs: unknown, active: unknown): string | null {
  if (!Array.isArray(tabs) || tabs.length > INDEX_MAX) return '"tabs" is a list of tile refs';
  if (!tabs.every(isRef)) return '"tabs" is a non-empty tile ref';
  if (new Set(tabs).size !== tabs.length) return '"tabs" lists each ref once';
  if (typeof active !== "string") return '"active" is text';
  const shown = tabs.length === 0 ? active === "" : tabs.includes(active);
  return shown ? null : '"active" is one of "tabs", or empty with none';
}

/** Why `value` is not a kit op, or null when it is one. */
export function kitOpProblem(value: unknown): string | null {
  if (!isRecord(value)) return "an op is an object";
  const kind = value.op;
  if (typeof kind !== "string") return 'an op names its kind in "op"';
  if (!Object.hasOwn(KEYS, kind)) return `${JSON.stringify(kind)} is not a kit op`;
  const [required, optional] = KEYS[kind as KitOp["op"]];
  const extra = Object.keys(value).find(
    (k) => k !== "op" && !required.includes(k) && !optional.includes(k),
  );
  if (extra !== undefined) return `a ${kind} op has no ${JSON.stringify(extra)}`;
  const missing = required.find((k) => !Object.hasOwn(value, k));
  if (missing !== undefined) return `a ${kind} op needs ${JSON.stringify(missing)}`;
  for (const key of ["leafId", "targetLeafId", "a", "b", "from", "to"]) {
    if (Object.hasOwn(value, key) && !isRef(value[key])) {
      return `${JSON.stringify(key)} is a non-empty tile ref`;
    }
  }
  if (Object.hasOwn(value, "axis") && !isAxis(value.axis)) return '"axis" is "row" or "column"';
  if (Object.hasOwn(value, "side") && !isSide(value.side)) return '"side" is "before" or "after"';
  if (Object.hasOwn(value, "target")) {
    const t = value.target;
    if (!isRecord(t) || Object.keys(t).sort().join(",") !== "axis,side,targetWorkspaceId") {
      return '"target" holds targetWorkspaceId, axis and side';
    }
    if (!isRef(t.targetWorkspaceId)) return '"targetWorkspaceId" is a non-empty tile ref';
    if (!isAxis(t.axis)) return '"axis" is "row" or "column"';
    if (!isSide(t.side)) return '"side" is "before" or "after"';
  }
  if (Object.hasOwn(value, "path") && !isPath(value.path)) {
    return '"path" is a list of at most 64 indexes';
  }
  if (Object.hasOwn(value, "sizes") && !isSizes(value.sizes)) {
    return '"sizes" is a list of two or more sizes';
  }
  if (kind === "tabs") return tabsProblem(value.tabs, value.active);
  if (Object.hasOwn(value, "entry")) {
    const problem = entryProblem(value.entry);
    if (problem !== null || kind !== "reopen") return problem;
    if (!reopensAs(value.entry as ClosedEntry, value.leafId as string)) {
      return "a reopen's \"leafId\" is its tile's own ref or one of its tabs, or its tab's";
    }
  }
  return null;
}

/** Whether a reopen of `entry` can put back `id`: a tile's own ref or one of its tabs (a tile
 *  whose own tab is open again comes back named for the next), or a tab's own ref; the twin of
 *  `reopens_as`. */
function reopensAs(entry: ClosedEntry, id: string): boolean {
  return entry.kind === "tab" ? entry.tab === id : entry.tileKey === id || entry.tabs.includes(id);
}

function nodeAt(root: MosaicNode | null, path: number[]): MosaicNode | null {
  let at = root;
  for (const i of path) {
    if (at?.kind !== "split") return null;
    at = at.children[i] ?? null;
  }
  return at;
}

/** Whether `op` can run on `root`; the twin of `can_apply`. */
function canApply(root: MosaicNode | null, op: KitOp): boolean {
  const has = (id: string) => findLeafPath(root, id) !== null;
  const splitLength = (path: number[]) => {
    const node = nodeAt(root, path);
    return node?.kind === "split" ? node.children.length : null;
  };
  switch (op.op) {
    case "pin":
    case "unpin":
      return false;
    case "place":
    case "close":
    case "closeToNeighbour":
      return true;
    case "splitAt":
      return has(op.targetLeafId) && !has(op.leafId);
    case "move":
      return has(op.leafId) && has(op.target.targetWorkspaceId);
    case "resize":
      return splitLength(op.path) === op.sizes.length;
    case "swap":
      return has(op.a) && has(op.b);
    case "evenOut":
      return op.path === undefined || splitLength(op.path) !== null;
    case "replace":
      return op.from === op.to || (has(op.from) && !has(op.to));
    case "remember":
    case "forget":
    case "tabs":
      return true;
    case "reopen":
      return op.entry.kind === "tab" || !has(op.leafId);
  }
}

/** `root` after `op`, or `KIT_OP_FAILED` when it can't run there. */
export function applyKitOp(
  root: MosaicNode | null,
  op: KitOp,
): MosaicNode | null | typeof KIT_OP_FAILED {
  if (!canApply(root, op)) return KIT_OP_FAILED;
  switch (op.op) {
    case "place":
      return appendLeaf(root, op.leafId);
    case "close":
      return pruneLeaf(root, op.leafId);
    case "closeToNeighbour":
      return pruneLeafToNeighbour(root, op.leafId);
    case "pin":
    case "unpin":
    case "remember":
    case "forget":
    case "tabs":
      return root;
    case "reopen":
      return reopen(root, op.entry, op.leafId);
  }
  // With no tree, only an even-out of every split and a replace of a leaf by itself pass
  // `canApply`, and both leave nothing.
  if (!root) return null;
  switch (op.op) {
    case "splitAt":
      return splitAt(root, op.targetLeafId, op.axis, op.side, op.leafId);
    case "move":
      return moveLeaf(root, op.leafId, op.target);
    case "resize":
      return setNodeSizes(root, op.path, op.sizes);
    case "swap":
      return swapLeaves(root, op.a, op.b);
    case "evenOut":
      return evenSizes(root, op.path);
    case "replace":
      return replaceLeafWorkspaceId(root, op.from, op.to);
  }
}

/** The tree half of a reopen, as `reopenClosed` places it: with no tree the one leaf; a tab into
 *  a tile the tree holds, so the tree is unchanged; a tile at its place while it fits, else
 *  beside the first leaf. */
function reopen(root: MosaicNode | null, entry: ClosedEntry, leafId: string): MosaicNode {
  if (!root) return { kind: "leaf", id: leafId };
  if (entry.kind === "tab") return root;
  const restored = entry.place ? restoreLeaf(root, entry.place, leafId) : null;
  return restored?.tree ?? splitAt(root, firstLeafId(root), "row", "after", leafId);
}

function firstLeafId(node: MosaicNode): string {
  return node.kind === "leaf" ? node.id : firstLeafId(node.children[0]);
}

const sameList = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

/** Two closed entries that are the same close, whatever order their keys were written in. */
function sameEntry(a: ClosedEntry, b: ClosedEntry): boolean {
  if (a.kind === "tab" || b.kind === "tab") {
    return (
      a.kind === "tab" &&
      b.kind === "tab" &&
      a.tileKey === b.tileKey &&
      a.index === b.index &&
      a.tab === b.tab
    );
  }
  const [p, q] = [a.place, b.place];
  const samePlace =
    p === null || q === null
      ? p === q
      : p.index === q.index &&
        p.axis === q.axis &&
        sameList(p.parent, q.parent) &&
        sameList(p.sizes, q.sizes);
  return (
    a.tileKey === b.tileKey &&
    a.active === b.active &&
    sameList(a.tabs, b.tabs) &&
    samePlace &&
    (a.minimized ?? false) === (b.minimized ?? false) &&
    (a.name ?? "") === (b.name ?? "")
  );
}

/** `closed` with the oldest past {@link CLOSED_KEPT} dropped, never a tile parked in the bottom
 *  bar. */
function keepNewest(closed: readonly ClosedEntry[]): readonly ClosedEntry[] {
  let over = closed.length - CLOSED_KEPT;
  return closed.filter((entry) => {
    if (over <= 0 || isMinimizedEntry(entry)) return true;
    over -= 1;
    return false;
  });
}

/** `closed` after `op`: the entry it remembers added as the newest (the oldest past
 *  {@link CLOSED_KEPT} dropped), or the newest copy of the one it forgets or reopens dropped. Any
 *  other op returns `closed` itself. */
export function applyClosed(closed: readonly ClosedEntry[], op: KitOp): readonly ClosedEntry[] {
  if (op.op === "remember") return keepNewest([...closed, op.entry]);
  if (op.op !== "forget" && op.op !== "reopen") return closed;
  for (let at = closed.length - 1; at >= 0; at--) {
    if (sameEntry(closed[at], op.entry)) return closed.filter((_, i) => i !== at);
  }
  return closed;
}
