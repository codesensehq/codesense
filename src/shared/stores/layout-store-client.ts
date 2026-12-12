// SPDX-License-Identifier: MIT
/**
 * The window store's copy of its layouts in the group files, with the tiles flag on. A team's
 * foreground (or one rail of it) and a workspace's tab grid each live in one group file: the
 * window reads it at launch (`hydrateLayouts`) and saves each gesture as kit ops with
 * `group_commit` (`saveLayout`), never by writing a file. The screen updates from the store at
 * once; the commit runs behind it.
 *
 * Resize steps on one split coalesce, last wins, into one commit per 100 ms;
 * `flushGroupCommits` sends what is pending now (gesture end, window close). A conflict reloads
 * the head and replays the ops on it, unless an agent's write touched the same tiles
 * (`collided`): then the window shows the head and drops the ops, and the person repeats the
 * gesture. A replay that conflicts again is replayed on the newer head, three times at most,
 * then dropped and logged; a commit that fails outright re-reads the head and shows it. Any
 * reply other than the next rev means another writer was folded in, so the window re-reads the
 * head and shows it.
 *
 * Another writer's change (an agent's ops) arrives through the host's live hub: the window
 * watches each file it shows on the host-only `group` topic and each org's index on `groups`,
 * and applies a newer head to that layout's slice alone, with its pending resizes on top. A
 * head the window already shows changes nothing in the store, so no mounted tile re-renders.
 * A context index change re-reads the heads, so a file a sync moved, deleted or restored is named
 * as not found, or no longer, without a group change.
 *
 * Each file also keeps what closed in it (`closedOf`), so ⇧⌘T reopens it where it was. The keys
 * save a close and its reopen with `saveLayout`'s `closes` ops, in the same commit as their tree
 * op, and `closedOf` shows them at once, before the commit's reply.
 *
 * A foreground's file keeps each tile's tabs and the one it shows (`tile-cell-tabs.ts`), so they
 * come back at launch. Each tree save carries a `tabs` op for every tile whose tabs differ from
 * the file's, in the same commit, so a tab moved into a tile of its own never sits in two; a tab
 * change alone is saved after 300 ms, or at once by `flushGroupCommits`. A terminal's and an
 * agent's tab are kept too: their sessions outlive the app, and come back in that tile. At launch the window puts the tabs back as a saved
 * workspace's joined tabs come back (`restoreCellTabs`), as it does for a file it first reads
 * later. Only a window that hydrated its layouts puts tabs back, and only its tiles' tabs are
 * the file's to save: a window that never did (a satellite) keeps the tabs a file holds through
 * its own saves. A tile is one cell in every foreground holding it (the flat one and its rails),
 * so a tab change saves to each, and none keeps a tab the person closed.
 *
 * With the flag on, `app-state.json` keeps the roots it held at launch as a read-only fallback:
 * `savedRoot` hands them back to the store's persist, so its bytes for them never change. With
 * the flag off nothing here reads or writes a group file, and `app-state.json` saves the layout
 * as before.
 */
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import {
  cellsOfTeam,
  restoreCellTabs,
  restoredShellKeys,
  restoredTerminalKeys,
  savesTab,
  useTileCellTabs,
} from "@/shared/stores/tile-cell-tabs";
import { logger } from "@/shared/lib/logger";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import { applyClosed, applyKitOp, KIT_OP_FAILED, kitOpProblem } from "@/shared/tiling/apply-kit-op";
import { isLayoutCause, type LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import {
  appendLeaf,
  leafPlace,
  nodeAt,
  replaceLeafWorkspaceId,
  splitAt,
  type Axis,
  type SplitSide,
  parseMosaicNode,
  presetOfTree,
  pruneLeaf,
  restoreLeaf,
  serializeMosaicNode,
  type MosaicNode,
  type SavedMosaicNode,
} from "@/shared/tiling/mosaic-tree";
import { isMinimizedEntry, type ClosedEntry } from "@/shared/tiling/tile-keys";
import { tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { closeTab, TABS_MAX, tabsOf, withCell, type CellTabsMap } from "@/shared/tiling/tile-tabs";
import { groupCommit, groupRead, type GroupFileRef, type GroupHead } from "@/tauri/commands";
import { CONTEXT_INDEX_CHANGED_EVENT, type ContextIndexChangedPayload } from "@/tauri/events";
import { listenScoped } from "@/shared/windows/listen-scoped";
import type { HubRow } from "@/features/dashboard/lib/live-hub";
import type { ViewerState } from "./viewer-store";
import { resetNotFoundForTests, setNotFound, type NotFoundRow } from "./not-found-store";
import { setUnreadableGroupFiles } from "./unreadable-group-files";

/** The layout a group file holds: a team's foreground (`railKey` null when flat, else the
 *  rail's key), the tab grid of the workspace with that store key, or that workspace's own tile
 *  tree while a slot area shows it. */
export type LayoutTarget =
  | { kind: "foreground"; teamKey: string; railKey: string | null }
  | { kind: "tabGrid"; workspaceKey: string }
  | { kind: "workspace"; workspaceKey: string };

/** The window store's slices this client reads and seeds. */
export type LayoutSlices = Pick<
  ViewerState,
  | "workspaces"
  | "activeWorkspace"
  | "foregroundLayout"
  | "foregroundLayoutByRail"
  | "tabGridLayout"
  | "gridsAsTabs"
  | "workspaceTileLayout"
>;

/** Applies a seed to the window store. */
type Seed = (update: (s: LayoutSlices) => Partial<LayoutSlices>) => void;

const COALESCE_MS = 100;
/** Replays of one gesture on a newer head before it is dropped. */
const REPLAYS = 3;
/** How long the context index is let settle before the heads are re-read. */
const INDEX_SETTLE_MS = 300;
/** How long a tab change waits for the ones after it before it is saved. */
const TABS_SETTLE_MS = 300;
/** Hex digits of the sha-256 kept in a file id. */
const ID_HEX = 32;

async function digest(text: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, ID_HEX);
}

/** The org and group file of `target`. The twin of `groups::file_id` in Rust; both read
 *  `tests/fixtures/group-file-ids.json`. */
export async function layoutFileRef(
  target: LayoutTarget,
): Promise<{ org: string; file: GroupFileRef }> {
  if (target.kind === "foreground") {
    const { teamKey, railKey } = target;
    const id = await digest(railKey === null ? teamKey : `${teamKey}\n${railKey}`);
    return { org: parseTeamKey(teamKey).orgSlug, file: { owner: "group", id: `fg-${id}` } };
  }
  const teamKey = parseWorkspaceKey(target.workspaceKey)?.teamKey ?? target.workspaceKey;
  const id = await digest(target.workspaceKey);
  const prefix = target.kind === "workspace" ? "wt" : "ws";
  return {
    org: parseTeamKey(teamKey).orgSlug,
    file: { owner: "workspace", id: `${prefix}-${id}` },
  };
}

/** The team whose cells hold `target`'s tiles' tabs: a foreground's, or a workspace tree's
 *  workspace's team. None for a tab grid, whose tabs are its workspace's own. */
function teamOfTarget(target: LayoutTarget): string | null {
  if (target.kind === "foreground") return target.teamKey;
  if (target.kind === "tabGrid") return null;
  return parseWorkspaceKey(target.workspaceKey)?.teamKey ?? null;
}

/**
 * The tree a workspace's own file holds, as the window takes it for workspace `workspaceId`:
 * null unless it holds the workspace's own leaf, and without the leaves `held` names (tiles a
 * foreground or another workspace's tree already holds), since a head holding them is stale. A
 * crash between a flatten's two writes leaves such a head.
 */
export function workspaceTreeOfHead(
  head: MosaicNode | null,
  workspaceId: string,
  held: ReadonlySet<string>,
): MosaicNode | null {
  if (!head || !leafIds(head).includes(workspaceId)) return null;
  let tree: MosaicNode | null = head;
  for (const leaf of leafIds(head)) {
    if (leaf !== workspaceId && held.has(leaf) && tree) tree = pruneLeaf(tree, leaf);
  }
  return tree;
}

function firstLeaf(node: MosaicNode): string {
  return node.kind === "leaf" ? node.id : firstLeaf(node.children[0]);
}

/** Ops that build `root` from no tree: place its first leaf, split each leaf off its left
 *  sibling, then set every split's sizes. */
export function buildOps(root: MosaicNode | null): KitOp[] {
  if (!root) return [];
  const ops: KitOp[] = [{ op: "place", leafId: firstLeaf(root) }];
  const grow = (node: MosaicNode) => {
    if (node.kind === "leaf") return;
    for (let i = 1; i < node.children.length; i++) {
      ops.push({
        op: "splitAt",
        targetLeafId: firstLeaf(node.children[i - 1]),
        axis: node.axis,
        side: "after",
        leafId: firstLeaf(node.children[i]),
      });
    }
    node.children.forEach(grow);
  };
  const size = (node: MosaicNode, path: number[]) => {
    if (node.kind === "leaf") return;
    ops.push({ op: "resize", path, sizes: node.sizes });
    node.children.forEach((child, i) => size(child, [...path, i]));
  };
  grow(root);
  size(root, []);
  return ops;
}

function applyAll(root: MosaicNode | null, ops: KitOp[]): MosaicNode | null | typeof KIT_OP_FAILED {
  let at = root;
  for (const op of ops) {
    const next = applyKitOp(at, op);
    if (next === KIT_OP_FAILED) return KIT_OP_FAILED;
    at = next;
  }
  return at;
}

/** Two trees alike but for float noise in their sizes. */
function sameTree(a: MosaicNode | null, b: MosaicNode | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === "leaf" || b.kind === "leaf") {
    return a.kind === "leaf" && b.kind === "leaf" && a.id === b.id;
  }
  return (
    a.axis === b.axis &&
    a.children.length === b.children.length &&
    a.sizes.every((s, i) => Math.abs(s - b.sizes[i]) < 1e-6) &&
    a.children.every((child, i) => sameTree(child, b.children[i]))
  );
}

interface LayoutFile {
  target: LayoutTarget;
  org: string;
  file: GroupFileRef;
  /** The head as the window last read or wrote it. */
  rev: number;
  tree: MosaicNode | null;
  /** The tree with the pending resizes applied. */
  shown: MosaicNode | null;
  /** Coalesced resizes by split path, sent in the order first seen. */
  pending: Map<string, KitOp>;
  timer: ReturnType<typeof setTimeout> | null;
  /** What closed, newest last, as the head holds it. */
  closed: readonly ClosedEntry[];
  /** Closed-list ops saved but not yet settled, shown on top of `closed`. */
  unsent: KitOp[];
  /** The leaves another writer's head brought, with the count of heads shown when each came
   *  (`headsShown`): a save asked for before then never saw them. */
  arrived: Map<string, number>;
  /** A leaf another writer's head put in another's place (one in, one out), by the new id: the
   *  old id it replaced. */
  replaced: Map<string, string>;
  /** Each tile's tabs as the head holds them, by leaf id; a tile with one tab has none. */
  tabs: ReadonlyMap<string, SavedTabs>;
  /** Whether the window put the file's tabs back in its cells, so the cells are what to save. */
  restored: boolean;
  /** The head holds a tree this build can't read (a newer build's, or damaged): the window shows
   *  what it had and writes nothing over it. */
  unparsed: boolean;
}

/** A tile's tabs as its leaf keeps them: in order, with the one it shows. */
export interface SavedTabs {
  tabs: readonly string[];
  active: string;
}

const ONE_TAB: SavedTabs = { tabs: [], active: "" };

/** Each tile's tabs in the saved tree `root`, by leaf id: the id `parseMosaicNode` reads the leaf
 *  as (`workspaceId`, else `id`), so the tabs stay with the tile the tree shows. */
function tabsOfSaved(root: unknown, into = new Map<string, SavedTabs>()): Map<string, SavedTabs> {
  if (!root || typeof root !== "object") return into;
  const node = root as {
    id?: unknown;
    workspaceId?: unknown;
    tabs?: unknown;
    active?: unknown;
    children?: unknown;
  };
  const leaf =
    typeof node.workspaceId === "string" && node.workspaceId.length > 0
      ? node.workspaceId
      : node.id;
  if (Array.isArray(node.children)) {
    for (const child of node.children) tabsOfSaved(child, into);
  } else if (typeof leaf === "string" && Array.isArray(node.tabs) && node.tabs.length > 0) {
    const tabs = node.tabs.filter((tab): tab is string => typeof tab === "string");
    into.set(leaf, { tabs, active: typeof node.active === "string" ? node.active : leaf });
  }
  return into;
}

/** `tabs` after `ops`, as the store keeps them: set by a `tabs` op, gone with a closed leaf, and
 *  renamed with a replaced one. */
function foldTabs(
  tabs: ReadonlyMap<string, SavedTabs>,
  ops: readonly KitOp[],
): ReadonlyMap<string, SavedTabs> {
  const next = new Map(tabs);
  for (const op of ops) {
    if (op.op === "tabs") {
      if (op.tabs.length === 0) next.delete(op.leafId);
      else next.set(op.leafId, { tabs: op.tabs, active: op.active });
    } else if (op.op === "close" || op.op === "closeToNeighbour") {
      next.delete(op.leafId);
    } else if (op.op === "replace" && op.from !== op.to) {
      const held = next.get(op.from);
      next.delete(op.from);
      const renamed = (key: string) => (key === op.from ? op.to : key);
      if (held) next.set(op.to, { tabs: held.tabs.map(renamed), active: renamed(held.active) });
    }
  }
  return next;
}

/** What leaf `leaf`'s tabs in `cells` save as: the tabs a launch puts back, none another tile
 *  already `claimed`, with its own ref; none for a tile left with one tab. A tab the file held
 *  (`filed`) of a kind this build can't read (a newer build's) is never put in a cell, so it is
 *  kept after the others: an older build's save never drops it. */
function savedTabsOf(
  cells: CellTabsMap,
  leaf: string,
  claimed: ReadonlySet<string>,
  filed: SavedTabs | undefined,
): SavedTabs {
  const held = tabsOf(cells, leaf);
  const tabs = held.keys.filter((key) => key === leaf || (savesTab(key) && !claimed.has(key)));
  if (!tabs.includes(leaf)) tabs.unshift(leaf);
  for (const key of filed?.tabs ?? [])
    if (tileKindOf(key) === null && !tabs.includes(key) && !claimed.has(key)) tabs.push(key);
  tabs.splice(TABS_MAX);
  if (tabs.length === 1) return ONE_TAB;
  return { tabs, active: tabs.includes(held.active) ? held.active : leaf };
}

const sameTabs = (a: SavedTabs, b: SavedTabs) =>
  a.active === b.active &&
  a.tabs.length === b.tabs.length &&
  a.tabs.every((t, i) => t === b.tabs[i]);

/** The `tabs` ops that make `held`, the tabs a foreground's file holds for the tree `root`, the
 *  team's cells. Cells the file's tabs were never put back in save nothing: each tile keeps the
 *  tabs the file held, so a rebuild's closes drop none. None for a tab grid. */
function tabsOps(f: LayoutFile, root: MosaicNode | null, held: ReadonlyMap<string, SavedTabs>) {
  const teamKey = teamOfTarget(f.target);
  if (teamKey === null || !root) return [];
  const cells = cellsOfTeam(useTileCellTabs.getState().byTeam, teamKey);
  const leaves = leafIds(root);
  const claimed = new Set(leaves);
  const ops: KitOp[] = [];
  for (const leaf of leaves) {
    const want = f.restored
      ? savedTabsOf(cells, leaf, claimed, held.get(leaf) ?? f.tabs.get(leaf))
      : (held.get(leaf) ?? f.tabs.get(leaf) ?? ONE_TAB);
    for (const tab of want.tabs) claimed.add(tab);
    if (sameTabs(want, held.get(leaf) ?? ONE_TAB)) continue;
    ops.push({ op: "tabs", leafId: leaf, tabs: [...want.tabs], active: want.active });
  }
  return ops;
}

/** Saves the tabs `f`'s tiles show that its file doesn't hold, once the window put them back. */
async function sendTabs(f: LayoutFile): Promise<void> {
  if (!f.restored) return;
  const ops = tabsOps(f, f.tree, f.tabs);
  if (ops.length > 0) await commit(f, ops);
}

/** Puts back the tabs `f`'s file holds in the cells of its team, in a window that hydrated its
 *  layouts; from then on its cells are what the file saves. */
function restoreTabs(f: LayoutFile): void {
  const teamKey = teamOfTarget(f.target);
  if (seed === null || teamKey === null) return;
  f.restored = true;
  if (!f.tree) return;
  // A shell tile of its own is put back too: its place outlasts its session.
  for (const leaf of leafIds(f.tree))
    if (tileRefOfKey(leaf)?.kind === "shell") restoredShellKeys.add(leaf);
  const shown = new Set(leafIds(f.tree));
  useTileCellTabs.getState().update(teamKey, (cells) => {
    let next = cells;
    for (const [leaf, saved] of f.tabs) {
      if (!shown.has(leaf)) continue;
      next = restoreCellTabs(next, leaf, { keys: saved.tabs, active: saved.active }, shown).cells;
    }
    // An agent's tile saved with no tabs of its own is put back as its one tab, so its session
    // settles into it.
    for (const leaf of shown)
      if (tileRefOfKey(leaf)?.kind === "agent" && !next.has(leaf)) {
        next = withCell(next, leaf, { keys: [leaf], active: leaf });
        restoredTerminalKeys.add(leaf);
      }
    return next;
  });
}

/** Takes into the cells of a window whose tabs were put back (`restored`) the tab changes between
 *  the head `f` held (`before`) and the newer one it holds now, another writer's (an agent, another
 *  window): a tab the head added joins its tile, one it dropped leaves it. A tab the cells hold
 *  that neither head named, the person's own not saved yet, stays. Without this the next cell
 *  save would write the cells back over the newer head's tabs. */
function takeHeadTabs(f: LayoutFile, before: ReadonlyMap<string, SavedTabs>): void {
  const teamKey = teamOfTarget(f.target);
  if (!f.restored || teamKey === null || !f.tree) return;
  const shown = new Set(leafIds(f.tree));
  useTileCellTabs.getState().update(teamKey, (cells) => {
    let next = cells;
    for (const leaf of shown) {
      const was = before.get(leaf) ?? ONE_TAB;
      const now = f.tabs.get(leaf) ?? ONE_TAB;
      if (sameTabs(was, now)) continue;
      for (const key of was.tabs)
        if (key !== leaf && !now.tabs.includes(key)) next = closeTab(next, leaf, key).cells;
      if (now.tabs.length > 0)
        next = restoreCellTabs(next, leaf, { keys: now.tabs, active: now.active }, shown).cells;
    }
    return next;
  });
}

const CLOSED_OPS: ReadonlySet<KitOp["op"]> = new Set(["remember", "forget", "reopen"]);

/** The closed entries a head holds; one the window can't read is left out. */
function closedOfHead(value: unknown): readonly ClosedEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is ClosedEntry => kitOpProblem({ op: "remember", entry }) === null,
  );
}

const foldClosed = (closed: readonly ClosedEntry[], ops: readonly KitOp[]) =>
  ops.reduce(applyClosed, closed);

let files = new Map<string, LayoutFile>();
let lane: Promise<void> = Promise.resolve();
let seed: Seed | null = null;
/** The roots `app-state.json` held at launch, by `slotKey`; set once the flag reads on. */
let launchRoots: Map<string, unknown> | null = null;
/** A launch is reading the group files (`hydrateLayouts`) and hasn't shown them yet. Meanwhile
 *  the store holds the trees `app-state.json` kept, so a save asked for then would write them
 *  over the files. A window that never hydrates (a satellite) saves as ever. */
let hydrating = false;
/** The layouts whose file the launch couldn't read: the store shows `app-state.json`'s tree for
 *  them, so no save is made from it until the file is read and shown. */
let unread = new Set<string>();
/** Stops the context index listener, once it is made. */
let indexWatch: Promise<() => void> | null = null;
let indexTimer: ReturnType<typeof setTimeout> | null = null;
let indexChange: IndexChange | null = null;
/** The orgs of the doc refs in the head each file was read at, by `fileKey`. */
let headDocOrgs = new Map<string, Set<string>>();
/** Stops each org index watch the client holds. */
let watches: Array<() => void> = [];
/** Stops each file's own watch, by `fileKey`, so a file let go stops being heard. */
let fileWatches = new Map<string, () => void>();
/** Stops the cell tabs' listener, once it is made. */
let stopTabs: (() => void) | null = null;
let tabsTimer: ReturnType<typeof setTimeout> | null = null;
/** The teams whose cells changed since their tabs were last saved. */
let tabTeams = new Set<string>();
/** The orgs whose `groups` view is watched. */
let watchedOrgs = new Set<string>();

/** A saved layout slot: the store slice that holds it (a rail's slice names its team too) and
 *  its key there. */
const slotKey = (slice: string, key: string) => `${slice}\n${key}`;

/** The tab grids `app-state.json` held at launch, as it held them; set once the flag reads on. */
let launchTabGrids: Record<string, unknown> = {};

/** Every saved root in `viewer`, the viewer section `app-state.json` held at launch. */
function rootsOf(viewer: Record<string, unknown>): Map<string, unknown> {
  const roots = new Map<string, unknown>();
  const record = (v: unknown) =>
    (v && typeof v === "object" ? v : {}) as Record<string, { root?: unknown } | undefined>;
  const add = (slice: string, layouts: unknown) => {
    for (const [key, layout] of Object.entries(record(layouts))) {
      if (layout && typeof layout === "object" && "root" in layout) {
        roots.set(slotKey(slice, key), layout.root);
      }
    }
  };
  add("foregroundLayout", viewer.foregroundLayout);
  for (const [teamKey, rails] of Object.entries(record(viewer.foregroundLayoutByRail))) {
    add(slotKey("foregroundLayoutByRail", teamKey), rails);
  }
  add("tabGridLayout", viewer.terminalTabGridSizes);
  return roots;
}

/**
 * The root the store's persist saves for slot `key` of `slice`: with the flag on, the one
 * `app-state.json` held at launch (none for a slot it didn't hold); else `root`, saved.
 */
export function savedRoot(
  slice: string,
  key: string,
  root: MosaicNode | null,
): SavedMosaicNode | null {
  if (!launchRoots) return serializeMosaicNode(root);
  return (launchRoots.get(slotKey(slice, key)) ?? null) as SavedMosaicNode | null;
}

/**
 * The tab grids `app-state.json` held at launch that `shown` (the store's) leaves out, as it held
 * them: with the flag on the store shows no tab grid that has no group file, and its persist still
 * saves the one it read. None with the flag off.
 */
export function heldTabGrids(shown: Record<string, unknown>): Record<string, unknown> {
  if (!launchRoots) return {};
  return Object.fromEntries(
    Object.entries(launchTabGrids).filter(([key]) => !Object.hasOwn(shown, key)),
  );
}

/** Whether the group files own each layout's root: the flag was on when the layouts hydrated. */
export function groupFilesOwnRoots(): boolean {
  return launchRoots !== null;
}

/** Runs `step` after every step before it, so ops reach a file in the order they were made. */
function inLane<T>(step: () => Promise<T>): Promise<T | undefined> {
  const run = lane.then(step);
  lane = run.then(
    () => {},
    (error) => console.error("group commit failed", error),
  );
  return run.catch(() => undefined);
}

const targetKey = (t: LayoutTarget) =>
  t.kind === "foreground"
    ? `fg\n${t.teamKey}\n${t.railKey ?? "\0"}`
    : `${t.kind === "workspace" ? "wt" : "ws"}\n${t.workspaceKey}`;

/** How many times this window took another writer's head, so a save knows which it was asked
 *  before. */
let headsShown = 0;

/** Notes the leaves a head another writer wrote brought into `f` (`f.tree` now), against the
 *  tree the window held at `held.rev`. A file's first read (rev 0) brings none: nothing the
 *  window saved is older than it. */
function noteArrived(f: LayoutFile, held: { rev: number; tree: MosaicNode | null }): void {
  if (held.rev === 0) return;
  headsShown += 1;
  const had = new Set(held.tree ? leafIds(held.tree) : []);
  const now = f.tree ? leafIds(f.tree) : [];
  const came = now.filter((id) => !had.has(id));
  for (const id of came) f.arrived.set(id, headsShown);
  // One leaf in for one out is a replace (a doc ref that moved, say): a save that still holds
  // the old id takes the new one in its place.
  const went = [...had].filter((id) => !now.includes(id));
  if (came.length === 1 && went.length === 1) f.replaced.set(came[0], went[0]);
}

/** The key `f`'s not-found rows are kept by. */
function fileKey(f: LayoutFile): string {
  return `${f.org}:${f.file.id}`;
}

async function readHead(f: LayoutFile): Promise<void> {
  takeHead(f, await groupRead(f.org, f.file));
}

function takeHead(f: LayoutFile, head: GroupHead | null): void {
  headDocOrgs.set(fileKey(f), docOrgsOfSaved(head?.tree));
  const tabsBefore = f.tabs;
  const held = { rev: f.rev, tree: f.tree };
  f.rev = head?.rev ?? 0;
  f.tree = parseMosaicNode(head?.tree ?? null);
  noteArrived(f, held);
  f.unparsed = head?.tree != null && f.tree === null;
  f.shown = f.tree;
  f.closed = closedOfHead(head?.closed);
  f.tabs = tabsOfSaved(head?.tree);
  takeHeadTabs(f, tabsBefore);
  setNotFound(fileKey(f), head?.notFound);
  closedChanged();
}

async function fileFor(target: LayoutTarget): Promise<LayoutFile> {
  const key = targetKey(target);
  const known = files.get(key);
  if (known) {
    // A file read before the launch (a save that ran first) has its tabs put back once it has.
    if (!known.restored) restoreTabs(known);
    return known;
  }
  const ref = await layoutFileRef(target);
  const f: LayoutFile = {
    target,
    ...ref,
    rev: 0,
    tree: null,
    shown: null,
    pending: new Map(),
    timer: null,
    closed: [],
    unsent: [],
    arrived: new Map(),
    replaced: new Map(),
    tabs: new Map(),
    restored: false,
    unparsed: false,
  };
  await readHead(f);
  restoreTabs(f);
  files.set(key, f);
  // Its closed list is readable only now it is held.
  closedChanged();
  await watchFile(f);
  return f;
}

/** Watches the host's view of `f`'s file and, once per org, of its org's index. The hub is
 *  loaded on first use: the window store reaches this module before the hub is built. */
async function watchFile(f: LayoutFile): Promise<void> {
  const { liveHub } = await import("@/features/dashboard/lib/live-hub");
  fileWatches.set(
    fileKey(f),
    liveHub.watch("group", `${f.org}:${f.file.id}`, (view) => {
      void inLane(() => applyFile(f, view.snapshot[0]));
    }),
  );
  if (watchedOrgs.has(f.org)) return;
  watchedOrgs.add(f.org);
  const org = f.org;
  watches.push(
    liveHub.watch("groups", org, (view) => {
      void inLane(() => applyIndex(org, view.snapshot));
    }),
  );
}

/** Shows `f`'s head with its pending resizes on top, unless that is `before`, what the store
 *  already shows. */
function reshow(f: LayoutFile, before: MosaicNode | null): void {
  const after = applyAll(f.tree, [...f.pending.values()]);
  f.shown = after === KIT_OP_FAILED ? f.tree : after;
  if (!sameTree(before, f.shown)) show(f);
}

/** Applies the `group` view's row for `f`: a newer file, or no file (re-read). A row the store
 *  can't read keeps what the window shows. */
async function applyFile(f: LayoutFile, row: HubRow | undefined): Promise<void> {
  if (row && "unreadable" in row) return;
  const before = f.shown;
  const file = row?.file as { rev: number; root: unknown; closed?: unknown } | undefined;
  if (file) setNotFound(fileKey(f), row?.notFound as NotFoundRow[] | undefined);
  if (!file) {
    if (f.rev === 0) return;
    await readHead(f);
  } else {
    if (file.rev <= f.rev) return;
    headDocOrgs.set(fileKey(f), docOrgsOfSaved(file.root));
    const tabsBefore = f.tabs;
    const held = { rev: f.rev, tree: f.tree };
    f.rev = file.rev;
    f.tree = parseMosaicNode(file.root);
    noteArrived(f, held);
    f.unparsed = file.root != null && f.tree === null;
    f.closed = closedOfHead(file.closed);
    f.tabs = tabsOfSaved(file.root);
    takeHeadTabs(f, tabsBefore);
    closedChanged();
  }
  reshow(f, before);
}

/** Notes the files of `org` the store can't read, then re-reads each file whose index row is
 *  past the rev the window holds. */
async function applyIndex(org: string, rows: HubRow[]): Promise<void> {
  setUnreadableGroupFiles(org, rows);
  for (const f of files.values()) {
    if (f.org !== org) continue;
    const row = rows.find((r) => r.id === f.file.id);
    if (typeof row?.rev !== "number" || row.rev <= f.rev) continue;
    const before = f.shown;
    await readHead(f);
    reshow(f, before);
  }
}

/** The org of the doc ref `key`, or null for any other key. */
function docOrgOf(key: unknown): string | null {
  const ref = typeof key === "string" ? tileRefOfKey(key) : null;
  return ref?.kind === "file" ? ref.org : null;
}

/** The orgs of the doc refs in the saved tree `root`, its tiles and their tabs. */
function docOrgsOfSaved(root: unknown, into = new Set<string>()): Set<string> {
  if (!root || typeof root !== "object") return into;
  const node = root as { id?: unknown; tabs?: unknown; children?: unknown };
  for (const key of [node.id, ...(Array.isArray(node.tabs) ? node.tabs : [])]) {
    const org = docOrgOf(key);
    if (org) into.add(org);
  }
  if (Array.isArray(node.children)) for (const child of node.children) docOrgsOfSaved(child, into);
  return into;
}

/** The orgs of the doc refs `f` holds: in the head it read last, tabs too, and on screen. */
function docOrgsOf(f: LayoutFile): Set<string> {
  const orgs = new Set(headDocOrgs.get(fileKey(f)));
  for (const key of f.shown ? leafIds(f.shown) : []) {
    const org = docOrgOf(key);
    if (org) orgs.add(org);
  }
  return orgs;
}

/** What changed in the context index since the heads were last re-read. */
interface IndexChange {
  orgs: Set<string>;
  /** Every org may have changed: the change list was capped, or all-orgs content changed. */
  all: boolean;
}

/**
 * Re-reads the heads of the files a context index change can touch: a sync can move, delete or
 * restore a file a tile names, and the index's first build brings the matches. The host's rows
 * are only sent on a group change, so they would keep naming a ref as gone, or miss one. A file
 * is re-read only when it holds a doc ref of a changed org. A head at the rev the window holds
 * updates only what it names as not found; a newer one is shown as {@link applyIndex} shows it.
 * A read that fails leaves its file as it was and the others are still read.
 */
async function rereadHeads(change: IndexChange): Promise<void> {
  for (const f of files.values()) {
    const orgs = docOrgsOf(f);
    if (orgs.size === 0) continue;
    if (!change.all && ![...orgs].some((org) => change.orgs.has(org))) continue;
    try {
      const before = f.shown;
      const held = f.rev;
      const head = await groupRead(f.org, f.file);
      const rev = head?.rev ?? 0;
      if (rev === held) setNotFound(fileKey(f), head?.notFound);
      if (rev <= held) continue;
      takeHead(f, head);
      reshow(f, before);
    } catch (error) {
      logger.warn("tiling", `A layout's file couldn't be read again: ${String(error)}`);
    }
  }
}

/** Listens for context index changes once, re-reading the heads when they settle. */
function watchIndex(): void {
  if (indexWatch) return;
  indexWatch = listenScoped<ContextIndexChangedPayload>(
    CONTEXT_INDEX_CHANGED_EVENT,
    "every-window",
    ({ payload }) => {
      const change = (indexChange ??= { orgs: new Set(), all: false });
      for (const org of payload.orgs) change.orgs.add(org);
      if (payload.truncated || payload.allOrgs) change.all = true;
      if (indexTimer !== null) clearTimeout(indexTimer);
      indexTimer = setTimeout(() => {
        indexTimer = null;
        const settled = indexChange;
        indexChange = null;
        if (settled) void inLane(() => rereadHeads(settled));
      }, INDEX_SETTLE_MS);
    },
  ).catch((error) => {
    logger.warn("tiling", `Context index changes can't be heard: ${String(error)}`);
    return () => {};
  });
}

/** The store's slices with `target` showing `root`; a foreground shown as `custom` unless
 *  `keepPreset`, which keeps the preset it held. */
function seeded(
  s: LayoutSlices,
  target: LayoutTarget,
  root: MosaicNode | null,
  keepPreset = false,
): Partial<LayoutSlices> {
  if (target.kind === "tabGrid") {
    const saved = s.tabGridLayout[target.workspaceKey];
    if (!saved || root?.kind !== "split") return {};
    return { tabGridLayout: { ...s.tabGridLayout, [target.workspaceKey]: { ...saved, root } } };
  }
  if (target.kind === "workspace") {
    // Only a workspace a slot area shows has a tree on screen: a head for one that left it, or
    // one that doesn't hold the workspace, shows nothing.
    const key = target.workspaceKey;
    const parsed = parseWorkspaceKey(key);
    const ws =
      parsed &&
      (s.workspaces[parsed.teamKey] ?? []).find((w) => workspaceKey(parsed.teamKey, w) === key);
    if (!ws || !Object.hasOwn(s.workspaceTileLayout, key)) return {};
    const tree = workspaceTreeOfHead(root, ws.id, heldElsewhere(s, key));
    if (!tree || sameTree(tree, s.workspaceTileLayout[key])) return {};
    return { workspaceTileLayout: { ...s.workspaceTileLayout, [key]: tree } };
  }
  const { teamKey, railKey } = target;
  const layout = (prior: ViewerState["foregroundLayout"][string] | undefined) => ({
    sizes: prior?.sizes ?? [],
    direction: prior?.direction ?? ("row" as const),
    preset: root && !keepPreset ? presetOfTree(root) : (prior?.preset ?? ("columns" as const)),
    root,
  });
  if (railKey === null) {
    return {
      foregroundLayout: { ...s.foregroundLayout, [teamKey]: layout(s.foregroundLayout[teamKey]) },
    };
  }
  const rails = s.foregroundLayoutByRail[teamKey] ?? {};
  return {
    foregroundLayoutByRail: {
      ...s.foregroundLayoutByRail,
      [teamKey]: { ...rails, [railKey]: layout(rails[railKey]) },
    },
  };
}

function show(f: LayoutFile) {
  const root = f.shown;
  seed?.((s) => seeded(s, f.target, root));
}

/** Sends `ops` on the file's rev and settles the reply. A commit that throws re-reads the
 *  head and shows it, so the next save goes out on a rev the store holds. */
/**
 * What became of a save: `placed` as sent, on the rev the window held, so the file holds what the
 * screen showed; `replayed` on a newer head, so where it landed is the head's to say; `dropped`,
 * the head shown without it.
 */
export type Placed = "placed" | "replayed" | "dropped";

async function commit(f: LayoutFile, ops: KitOp[]): Promise<Placed> {
  let placed: Placed = "dropped";
  try {
    placed = await place(f, ops);
    if (placed === "placed") return placed;
  } catch (error) {
    logger.warn("tiling", `A layout change wasn't saved: ${String(error)}`);
    await readHead(f);
  }
  show(f);
  return placed;
}

/**
 * Sends `ops` on the file's rev, and after each plain conflict reloads the head and replays them
 * on it, up to {@link REPLAYS} times; past that the gesture is dropped and logged. `placed` when
 * the first send placed them as the next rev, which the screen already shows; else the file holds
 * the head to show.
 */
async function place(f: LayoutFile, ops: KitOp[]): Promise<Placed> {
  for (let replay = 0; ; replay++) {
    const base = f.rev;
    const reply = await groupCommit(f.org, f.file, base, ops);
    if ("rev" in reply) {
      const after = applyAll(f.tree, ops);
      if (reply.rev !== base + 1 || after === KIT_OP_FAILED) {
        await readHead(f);
        return "replayed";
      }
      f.rev = reply.rev;
      f.tree = after;
      f.closed = foldClosed(f.closed, ops);
      f.tabs = foldTabs(f.tabs, ops);
      closedChanged();
      const shown = applyAll(after, [...f.pending.values()]);
      f.shown = shown === KIT_OP_FAILED ? after : shown;
      return replay === 0 ? "placed" : "replayed";
    }
    await readHead(f);
    if (reply.conflict.collided) return "dropped";
    if (replay === REPLAYS) {
      logger.warn("tiling", `A layout change was dropped after ${REPLAYS} conflicting replays`);
      return "dropped";
    }
  }
}

async function sendPending(f: LayoutFile): Promise<void> {
  if (f.timer !== null) clearTimeout(f.timer);
  f.timer = null;
  if (f.pending.size === 0) return;
  const ops = [...f.pending.values()];
  f.pending.clear();
  await commit(f, ops);
}

/**
 * Saves `next`, the layout `target` now shows, made by `gesture`, for `cause`: the person's
 * gesture or the app's own save (`gestures.ts`). A resize waits up to 100 ms for the steps after
 * it; any other gesture sends at once. When `gesture` doesn't make `next` from what the file
 * holds (no file yet, or no gesture), the ops close what it holds and build `next`. `closes` are
 * closed-list ops (`remember`, `forget`, `reopen`) sent in the same commit, after the tree's; with the tree
 * unchanged they are sent alone. A missing or unregistered cause throws in dev and tests; in
 * release it is logged and the layout still saved.
 */
export function saveLayout(
  target: LayoutTarget,
  next: MosaicNode | null,
  cause: LayoutCause,
  gesture?: KitOp,
  closes: readonly KitOp[] = [],
): void {
  if (!isLayoutCause(cause)) {
    const problem = `A layout save has no registered cause: ${JSON.stringify(cause) ?? "none"}`;
    if (import.meta.env.DEV) throw new Error(problem);
    logger.warn("tiling", problem);
  }
  // Shown by `closedOf` at once; settled into the head's list when the commit is placed.
  const unsent = [...(gesture ? [gesture] : []), ...closes].filter((op) => CLOSED_OPS.has(op.op));
  const held = files.get(targetKey(target));
  held?.unsent.push(...unsent);
  if (held && unsent.length > 0) closedChanged();
  // Asked for while the files are being read, `next` is drawn from the launch's stale trees.
  const early = hydrating;
  // The heads shown so far: a tile a later one brings is one `next` never saw.
  const asked = headsShown;
  const placed = inLane(async (): Promise<Placed> => {
    try {
      // Nothing is saved, so nothing contradicts the screen.
      if (!(await tilesEnabled())) return "placed";
      // The file's own tree is about to show: writing this one over it would undo it.
      if (early) return "dropped";
      const f = await fileFor(target);
      // Not read at launch, the store still shows `app-state.json`'s tree, which `next` is drawn
      // from: the file shows in its place instead.
      if (unread.delete(targetKey(target))) {
        show(f);
        return "dropped";
      }
      // Its file holds a tree this build can't read: any write would be built over nothing.
      if (f.unparsed) return "dropped";
      return await save(f, next, gesture, [...closes], asked);
    } finally {
      if (held) {
        held.unsent = held.unsent.filter((op) => !unsent.includes(op));
        if (unsent.length > 0) closedChanged();
      }
    }
  }).then((outcome) => outcome ?? "dropped");
  for (const op of unsent) placedBy.set(op, placed);
}

/** What became of the save that sent closed-list op `op` (a reopen, say), once its reply is
 *  in; undefined for an op no save sent. */
export function whenPlaced(op: KitOp): Promise<Placed> | undefined {
  return placedBy.get(op);
}

const placedBy = new WeakMap<KitOp, Promise<Placed>>();

async function save(
  f: LayoutFile,
  next: MosaicNode | null,
  gesture: KitOp | undefined,
  closes: KitOp[],
  asked: number,
): Promise<Placed> {
  const made = gesture ? applyAll(f.shown, [gesture]) : KIT_OP_FAILED;
  const resizes = gesture?.op === "resize" && closes.length === 0;
  if (resizes && made !== KIT_OP_FAILED && sameTree(made, next)) {
    f.pending.set(JSON.stringify(gesture.path), gesture);
    f.shown = made;
    f.timer ??= setTimeout(() => void inLane(() => sendPending(f)), COALESCE_MS);
    return "placed";
  }
  await sendPending(f);
  if (sameTree(f.tree, next)) {
    const rest = [...closes, ...tabsOps(f, f.tree, f.tabs)];
    return rest.length > 0 ? commit(f, rest) : "placed";
  }
  const replays = gesture && made !== KIT_OP_FAILED && sameTree(made, next);
  // A rebuild keeps the tiles another writer added after this save was asked for: the gesture
  // never saw them, so it can't have meant to close them. (The screen shows them already, from
  // that writer's head.)
  if (!replays) next = withArrivedSince(f, next, asked);
  const ops = replays
    ? [gesture]
    : [
        ...(f.tree ? leafIds(f.tree).map((leafId): KitOp => ({ op: "close", leafId })) : []),
        ...buildOps(next),
        // A rebuilt reopen still takes its entry off the list.
        ...(gesture?.op === "reopen" ? [{ op: "forget", entry: gesture.entry } as const] : []),
      ];
  f.shown = next;
  const tabs = tabsOps(f, next, foldTabs(f.tabs, ops));
  return commit(f, [...ops, ...closes, ...tabs]);
}

/** `next` with each leaf the head holds that came after `asked` (`LayoutFile.arrived`), and
 *  `next` lacks, put back where the head has it. */
function withArrivedSince(
  f: LayoutFile,
  next: MosaicNode | null,
  asked: number,
): MosaicNode | null {
  if (!f.tree) return next;
  let tree = next;
  const has = new Set(tree ? leafIds(tree) : []);
  for (const id of leafIds(f.tree)) {
    if ((f.arrived.get(id) ?? 0) <= asked || has.has(id)) continue;
    has.add(id);
    const old = f.replaced.get(id);
    if (tree && old !== undefined && has.has(old)) {
      tree = replaceLeafWorkspaceId(tree, old, id);
      has.delete(old);
      continue;
    }
    // Beside the tile it sits beside in the head, wherever the gesture moved that one.
    const beside = neighbourOf(f.tree, id);
    if (tree && beside && has.has(beside.anchor)) {
      tree = splitAt(tree, beside.anchor, beside.axis, beside.side, id);
      continue;
    }
    const place = leafPlace(f.tree, id);
    tree = !tree
      ? { kind: "leaf", id }
      : ((place && restoreLeaf(tree, place, id)?.tree) ?? appendLeaf(tree, id));
  }
  return tree;
}

/** The leaf `id` sits beside in `head` (the sibling before it, else the one after), with the
 *  axis and the side of it `id` is on; null for a root leaf or one alone in its split. */
function neighbourOf(
  head: MosaicNode,
  id: string,
): { anchor: string; axis: Axis; side: SplitSide } | null {
  const place = leafPlace(head, id);
  const parent = place ? nodeAt(head, place.parent) : null;
  if (!place || parent?.kind !== "split") return null;
  const before = parent.children[place.index - 1];
  const after = parent.children[place.index + 1];
  if (before) return { anchor: leafIds(before).at(-1)!, axis: parent.axis, side: "after" };
  if (after) return { anchor: leafIds(after)[0], axis: parent.axis, side: "before" };
  return null;
}

let closedVersion = 0;
const closedListeners = new Set<() => void>();

function closedChanged(): void {
  closedVersion += 1;
  for (const listener of closedListeners) listener();
}

/** Calls `listener` whenever a file's closed list changes (a close, a reopen, a read of a newer
 *  head); returns its unsubscribe. With `closedVersion`, the `useSyncExternalStore` pair. */
export function subscribeClosed(listener: () => void): () => void {
  closedListeners.add(listener);
  return () => {
    closedListeners.delete(listener);
  };
}

/** A number that changes with every change to any file's closed list. */
export function closedVersionOf(): number {
  return closedVersion;
}

/** Whether a launch is reading the group files and hasn't shown them yet (`hydrateLayouts`):
 *  meanwhile the store holds `app-state.json`'s trees, so a tile the files hold reads as gone. */
export function layoutsHydrating(): boolean {
  return hydrating;
}

/** Every tab key of every tile any file holds parked in the bottom bar: they stay open, so
 *  nothing returns them to a tray or lets the keep-alive unload them. */
export function minimizedTileKeys(): Set<string> {
  const keys = new Set<string>();
  for (const f of files.values()) {
    for (const entry of foldClosed(f.closed, f.unsent)) {
      if (isMinimizedEntry(entry)) for (const key of entry.tabs) keys.add(key);
    }
  }
  return keys;
}

/** What closed in `target`'s file, newest last, with the closes saved since on top. Empty before
 *  the file is read. */
export function closedOf(target: LayoutTarget): readonly ClosedEntry[] {
  const f = files.get(targetKey(target));
  return f ? foldClosed(f.closed, f.unsent) : [];
}

function leafIds(node: MosaicNode): string[] {
  return node.kind === "leaf" ? [node.id] : node.children.flatMap(leafIds);
}

/** The leaves of every tree but workspace `key`'s own that its team's stored layouts hold: each
 *  foreground (flat and per rail) and each other workspace's tree. */
export function heldElsewhere(s: LayoutSlices, key: string): Set<string> {
  const teamKey = parseWorkspaceKey(key)?.teamKey ?? "";
  const roots = [
    s.foregroundLayout[teamKey]?.root,
    ...Object.values(s.foregroundLayoutByRail[teamKey] ?? {}).map((l) => l?.root),
    ...Object.entries(s.workspaceTileLayout)
      .filter(([other]) => other !== key && parseWorkspaceKey(other)?.teamKey === teamKey)
      .map(([, root]) => root),
  ];
  return new Set(roots.flatMap((root) => (root ? leafIds(root) : [])));
}

/**
 * Sends every pending coalesced commit now (of every file, or of `target`'s) and resolves when
 * each reply has come back, a conflict's after its reload and replay. With nothing pending it
 * resolves with no call.
 */
export function flushGroupCommits(target?: LayoutTarget): Promise<void> {
  return inLane(async () => {
    const key = target && targetKey(target);
    for (const [k, f] of files) {
      if (key !== undefined && k !== key) continue;
      await sendPending(f);
      await sendTabs(f);
    }
  });
}

/** Saves, after {@link TABS_SETTLE_MS}, the tabs of each team whose cells change. */
function watchTabs(): void {
  stopTabs ??= useTileCellTabs.subscribe((s, prev) => {
    if (s.byTeam === prev.byTeam) return;
    for (const teamKey of Object.keys(s.byTeam)) {
      if (cellsOfTeam(s.byTeam, teamKey) !== cellsOfTeam(prev.byTeam, teamKey)) {
        tabTeams.add(teamKey);
      }
    }
    if (tabTeams.size === 0 || tabsTimer !== null) return;
    tabsTimer = setTimeout(() => {
      tabsTimer = null;
      const teams = tabTeams;
      tabTeams = new Set();
      void inLane(async () => {
        for (const f of files.values()) {
          const teamKey = teamOfTarget(f.target);
          if (teamKey !== null && teams.has(teamKey)) await sendTabs(f);
        }
      });
    }, TABS_SETTLE_MS);
  });
}

/** The file `target` lives in and the rev this window holds of it, after every pending commit is
 *  sent: what a write across two files (`window_move_tile`) names as its source base. Undefined
 *  with the flag off. */
export function layoutHead(
  target: LayoutTarget,
): Promise<{ org: string; file: GroupFileRef; rev: number } | undefined> {
  return inLane(async () => {
    if (!(await tilesEnabled())) return undefined;
    const f = await fileFor(target);
    await sendPending(f);
    return { org: f.org, file: f.file, rev: f.rev };
  }).then((head) => head ?? undefined);
}

/** Reads `target`'s head and shows it: after a write this client didn't make (a tile moved out
 *  to another window), so the next save is on a rev the store holds. */
export function reloadLayout(target: LayoutTarget): Promise<void> {
  return inLane(async () => {
    const f = await fileFor(target);
    const before = f.shown;
    await readHead(f);
    reshow(f, before);
  }).then(() => undefined);
}

/** The layouts `state` holds: each team's foreground and rails, and each saved tab grid. */
function targetsOf(state: LayoutSlices): LayoutTarget[] {
  const teams = new Set([...Object.keys(state.workspaces), ...Object.keys(state.foregroundLayout)]);
  return [
    ...[...teams].map((teamKey): LayoutTarget => ({ kind: "foreground", teamKey, railKey: null })),
    ...Object.entries(state.foregroundLayoutByRail).flatMap(([teamKey, rails]) =>
      Object.keys(rails).map((railKey): LayoutTarget => ({ kind: "foreground", teamKey, railKey })),
    ),
    ...Object.keys(state.tabGridLayout).map(
      (workspaceKey): LayoutTarget => ({
        kind: "tabGrid",
        workspaceKey,
      }),
    ),
  ];
}

/** The one tile a team's flat foreground starts as with no group file: its active workspace, or
 *  none with no workspace open. A rail starts with none. */
function oneTile(state: LayoutSlices, target: LayoutTarget): MosaicNode | null {
  if (target.kind !== "foreground" || target.railKey !== null) return null;
  const active = state.activeWorkspace[target.teamKey];
  const open = (state.workspaces[target.teamKey] ?? []).some((w) => w.id === active);
  return open ? { kind: "leaf", id: active } : null;
}

/**
 * Reads the group file of every layout `state` holds and shows each tree found through `set`,
 * which also shows a head a later conflict reloads. `app-state.json`'s roots are never shown: a
 * foreground with no group file starts as one tile (`oneTile`), saved as its file, keeping its
 * preset, and a tab grid with none is not shown, so each workspace with no tab-grid file shows its
 * terminals as tabs. `launch` is the viewer section `app-state.json` held, whose roots and unshown
 * tab grids (`heldTabGrids`) the store then saves unchanged, so a flag-off launch reads the
 * section it left.
 */
export function hydrateLayouts(
  state: LayoutSlices,
  set: Seed,
  launch: Record<string, unknown> = {},
): Promise<void> {
  hydrating = true;
  return inLane(async () => {
    if (!(await tilesEnabled())) return;
    launchRoots = rootsOf(launch);
    const grids = launch.terminalTabGridSizes;
    launchTabGrids = grids && typeof grids === "object" ? { ...grids } : {};
    seed = set;
    watchIndex();
    const fresh: LayoutTarget[] = [];
    const filedGrids = new Set<string>();
    for (const target of targetsOf(state)) {
      // One file the store can't read leaves the rest to read; it is neither seeded nor saved
      // over until it reads (`unread`).
      const f = await fileFor(target).catch((error: unknown) => {
        logger.warn("tiling", `Layout file not read at launch: ${String(error)}`);
        unread.add(targetKey(target));
        return null;
      });
      if (!f) continue;
      if (f.unparsed) logger.warn("tiling", "A layout's file holds a tree this build can't read");
      else if (!f.tree) fresh.push(target);
      else {
        show(f);
        if (target.kind === "tabGrid") filedGrids.add(target.workspaceKey);
      }
    }
    watchTabs();
    const tiles: Array<[LayoutTarget, MosaicNode]> = [];
    set((s) => {
      const grids = { ...s.tabGridLayout };
      let next: Partial<LayoutSlices> = {};
      for (const target of fresh) {
        if (target.kind === "tabGrid") {
          delete grids[target.workspaceKey];
          continue;
        }
        const tile = oneTile(s, target);
        if (tile) tiles.push([target, tile]);
        next = { ...next, ...seeded({ ...s, ...next }, target, tile, true) };
      }
      const asTabs = Object.fromEntries(
        Object.entries(s.workspaces).flatMap(([teamKey, list]) =>
          list
            .map((ws) => workspaceKey(teamKey, ws))
            .filter((key) => !filedGrids.has(key))
            .map((key) => [key, true as const]),
        ),
      );
      return { ...next, tabGridLayout: grids, gridsAsTabs: asTabs };
    });
    hydrating = false;
    // Queued behind this step, so each save reads the head this step read.
    for (const [target, tile] of tiles) saveLayout(target, tile, { system: "launch.oneTile" });
  }).finally(() => {
    hydrating = false;
  });
}

/**
 * Lets go of the window's copy of workspace layout `target`, once every commit before it is sent:
 * its head, its watch and its notes, so a workspace that left its slot area holds nothing for the
 * rest of the session. Its file stays as it is; showing the workspace in an area again reads it
 * afresh. Only while `unbound` still holds when its turn comes: a workspace sent to an area again
 * meanwhile keeps its copy.
 */
export function releaseLayout(target: LayoutTarget, unbound: () => boolean): Promise<void> {
  return inLane(async () => {
    if (target.kind !== "workspace") return;
    const key = targetKey(target);
    const f = files.get(key);
    if (!f || !unbound()) return;
    await sendPending(f);
    if (f.timer !== null) clearTimeout(f.timer);
    files.delete(key);
    fileWatches.get(fileKey(f))?.();
    fileWatches.delete(fileKey(f));
    headDocOrgs.delete(fileKey(f));
    closedChanged();
  }).then(() => undefined);
}

/** Forgets every file, pending commit and watch, so a test starts clean. */
export function resetLayoutClientForTests(): void {
  headsShown = 0;
  for (const f of files.values()) if (f.timer !== null) clearTimeout(f.timer);
  for (const stop of watches) stop();
  watches = [];
  for (const stop of fileWatches.values()) stop();
  fileWatches = new Map();
  watchedOrgs = new Set();
  void indexWatch?.then((stop) => stop());
  indexWatch = null;
  if (indexTimer !== null) clearTimeout(indexTimer);
  indexTimer = null;
  indexChange = null;
  headDocOrgs = new Map();
  stopTabs?.();
  stopTabs = null;
  if (tabsTimer !== null) clearTimeout(tabsTimer);
  tabsTimer = null;
  tabTeams = new Set();
  files = new Map();
  unread = new Set();
  lane = Promise.resolve();
  seed = null;
  launchRoots = null;
  hydrating = false;
  launchTabGrids = {};
  resetNotFoundForTests();
}
/**
 * A workspace's own group file as it is on disk now, for a workspace no area shows: its tile tree
 * (null when the file holds none for `workspaceId`) and each tile's saved tabs by leaf id. Reads
 * only: it keeps no head, watches nothing and puts no tab back in a cell. Rejects when the file
 * can't be read.
 */
export async function peekWorkspaceLayout(
  workspaceKey: string,
  workspaceId: string,
  held: ReadonlySet<string> = new Set(),
): Promise<{
  tree: MosaicNode | null;
  tabs: ReadonlyMap<string, SavedTabs>;
  /** The groups parked in the bottom bar, as the head keeps them. */
  minimized: readonly Extract<ClosedEntry, { kind: "tile" }>[];
}> {
  const { org, file } = await layoutFileRef({ kind: "workspace", workspaceKey });
  const head = await groupRead(org, file);
  const tree = workspaceTreeOfHead(parseMosaicNode(head?.tree ?? null), workspaceId, held);
  return {
    tree,
    tabs: tree ? tabsOfSaved(head?.tree) : new Map(),
    minimized: tree ? closedOfHead(head?.closed).filter(isMinimizedEntry) : [],
  };
}

/** The tree `target`'s group file holds, read once and then kept (undefined when unread). */
export const readLayout = (t: LayoutTarget) => inLane(async () => (await fileFor(t)).tree);
