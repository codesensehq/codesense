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
 * With the flag on, `app-state.json` keeps the roots it held at launch as a read-only fallback:
 * `savedRoot` hands them back to the store's persist, so its bytes for them never change. With
 * the flag off nothing here reads or writes a group file, and `app-state.json` saves the layout
 * as before.
 */
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { logger } from "@/shared/lib/logger";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import { applyClosed, applyKitOp, KIT_OP_FAILED, kitOpProblem } from "@/shared/tiling/apply-kit-op";
import { isLayoutCause, type LayoutCause } from "@/shared/tiling/gestures";
import type { KitOp } from "@/shared/tiling/kit-op";
import {
  parseMosaicNode,
  serializeMosaicNode,
  type MosaicNode,
  type SavedMosaicNode,
} from "@/shared/tiling/mosaic-tree";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { groupCommit, groupRead, type GroupFileRef, type GroupHead } from "@/tauri/commands";
import { CONTEXT_INDEX_CHANGED_EVENT, type ContextIndexChangedPayload } from "@/tauri/events";
import { listenScoped } from "@/shared/windows/listen-scoped";
import type { HubRow } from "@/features/dashboard/lib/live-hub";
import type { ViewerState } from "./viewer-store";
import { resetNotFoundForTests, setNotFound, type NotFoundRow } from "./not-found-store";
import { setUnreadableGroupFiles } from "./unreadable-group-files";

/** The layout a group file holds: a team's foreground (`railKey` null when flat, else the
 *  rail's key) or the tab grid of the workspace with that store key. */
export type LayoutTarget =
  | { kind: "foreground"; teamKey: string; railKey: string | null }
  | { kind: "tabGrid"; workspaceKey: string };

/** The window store's slices this client reads and seeds. */
export type LayoutSlices = Pick<
  ViewerState,
  | "workspaces"
  | "activeWorkspace"
  | "foregroundLayout"
  | "foregroundLayoutByRail"
  | "tabGridLayout"
  | "gridsAsTabs"
>;

/** Applies a seed to the window store. */
type Seed = (update: (s: LayoutSlices) => Partial<LayoutSlices>) => void;

const COALESCE_MS = 100;
/** Replays of one gesture on a newer head before it is dropped. */
const REPLAYS = 3;
/** How long the context index is let settle before the heads are re-read. */
const INDEX_SETTLE_MS = 300;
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
  return { org: parseTeamKey(teamKey).orgSlug, file: { owner: "workspace", id: `ws-${id}` } };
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
/** Stops the context index listener, once it is made. */
let indexWatch: Promise<() => void> | null = null;
let indexTimer: ReturnType<typeof setTimeout> | null = null;
let indexChange: IndexChange | null = null;
/** The orgs of the doc refs in the head each file was read at, by `fileKey`. */
let headDocOrgs = new Map<string, Set<string>>();
/** Stops each live-hub watch the client holds. */
let watches: Array<() => void> = [];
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
  t.kind === "foreground" ? `fg\n${t.teamKey}\n${t.railKey ?? "\0"}` : `ws\n${t.workspaceKey}`;

/** The key `f`'s not-found rows are kept by. */
function fileKey(f: LayoutFile): string {
  return `${f.org}:${f.file.id}`;
}

async function readHead(f: LayoutFile): Promise<void> {
  takeHead(f, await groupRead(f.org, f.file));
}

function takeHead(f: LayoutFile, head: GroupHead | null): void {
  headDocOrgs.set(fileKey(f), docOrgsOfSaved(head?.tree));
  f.rev = head?.rev ?? 0;
  f.tree = parseMosaicNode(head?.tree ?? null);
  f.shown = f.tree;
  f.closed = closedOfHead(head?.closed);
  setNotFound(fileKey(f), head?.notFound);
}

async function fileFor(target: LayoutTarget): Promise<LayoutFile> {
  const key = targetKey(target);
  const known = files.get(key);
  if (known) return known;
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
  };
  await readHead(f);
  files.set(key, f);
  await watchFile(f);
  return f;
}

/** Watches the host's view of `f`'s file and, once per org, of its org's index. The hub is
 *  loaded on first use: the window store reaches this module before the hub is built. */
async function watchFile(f: LayoutFile): Promise<void> {
  const { liveHub } = await import("@/features/dashboard/lib/live-hub");
  watches.push(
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
    f.rev = file.rev;
    f.tree = parseMosaicNode(file.root);
    f.closed = closedOfHead(file.closed);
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
  const { teamKey, railKey } = target;
  const layout = (prior: ViewerState["foregroundLayout"][string] | undefined) => ({
    sizes: prior?.sizes ?? [],
    direction: prior?.direction ?? ("row" as const),
    preset: root && !keepPreset ? ("custom" as const) : (prior?.preset ?? ("columns" as const)),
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
  const placed = inLane(async (): Promise<Placed> => {
    try {
      // Nothing is saved, so nothing contradicts the screen.
      if (!(await tilesEnabled())) return "placed";
      return await save(await fileFor(target), next, gesture, [...closes]);
    } finally {
      if (held) held.unsent = held.unsent.filter((op) => !unsent.includes(op));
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
  if (sameTree(f.tree, next)) return closes.length > 0 ? commit(f, closes) : "placed";
  const replays = gesture && made !== KIT_OP_FAILED && sameTree(made, next);
  const ops = replays
    ? [gesture]
    : [
        ...(f.tree ? leafIds(f.tree).map((leafId): KitOp => ({ op: "close", leafId })) : []),
        ...buildOps(next),
        // A rebuilt reopen still takes its entry off the list.
        ...(gesture?.op === "reopen" ? [{ op: "forget", entry: gesture.entry } as const] : []),
      ];
  f.shown = next;
  return commit(f, [...ops, ...closes]);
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

/**
 * Sends every pending coalesced commit now (of every file, or of `target`'s) and resolves when
 * each reply has come back, a conflict's after its reload and replay. With nothing pending it
 * resolves with no call.
 */
export function flushGroupCommits(target?: LayoutTarget): Promise<void> {
  return inLane(async () => {
    const key = target && targetKey(target);
    for (const [k, f] of files) if (key === undefined || k === key) await sendPending(f);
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
      (workspaceKey): LayoutTarget => ({ kind: "tabGrid", workspaceKey }),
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
      const f = await fileFor(target);
      if (!f.tree) fresh.push(target);
      else {
        show(f);
        if (target.kind === "tabGrid") filedGrids.add(target.workspaceKey);
      }
    }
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
    // Queued behind this step, so each save reads the head this step read.
    for (const [target, tile] of tiles) saveLayout(target, tile, { system: "launch.oneTile" });
  });
}

/** Forgets every file, pending commit and watch, so a test starts clean. */
export function resetLayoutClientForTests(): void {
  for (const f of files.values()) if (f.timer !== null) clearTimeout(f.timer);
  for (const stop of watches) stop();
  watches = [];
  watchedOrgs = new Set();
  void indexWatch?.then((stop) => stop());
  indexWatch = null;
  if (indexTimer !== null) clearTimeout(indexTimer);
  indexTimer = null;
  indexChange = null;
  headDocOrgs = new Map();
  files = new Map();
  lane = Promise.resolve();
  seed = null;
  launchRoots = null;
  launchTabGrids = {};
  resetNotFoundForTests();
}
/** The tree `target`'s group file holds, read once and then kept (undefined when unread). */
export const readLayout = (t: LayoutTarget) => inLane(async () => (await fileFor(t)).tree);
