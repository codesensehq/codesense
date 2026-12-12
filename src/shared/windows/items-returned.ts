// SPDX-License-Identifier: MIT
/**
 * `main`'s side of an item coming back (`window:items-returned`, sent by
 * `src-tauri/src/windows/moves.rs` and `returns.rs` after `main`'s owner map). What
 * happens to an item depends on its kind and its team, never on the window it left:
 * - a tab opens in its origin team, through `openFile` with `keepLayout`, so the active
 *   team and the layout stay as they are. `openFile`'s exact-path match dedupes a tab
 *   that is already open. With tiles on, a file opens as a tile tab where a tab opens
 *   (`tryOpenKeyInTiles`); one another window holds focuses that window and opens nothing here,
 *   and with every tile full or no tiles shown it opens as a viewer tab. An item whose team is
 *   not ready yet is queued and opens when the team is;
 * - a tile, and a tab a Bring here moved for a tile (`viaTile`), opens nothing: the tile is
 *   already in `main`'s files and its host mounts the body once the owner map names `main`. Its
 *   seq is applied at once. For `removed_team` from a team deletion the sessions of its terminal
 *   tiles end, through the path `closeTeam` takes for `main`'s, so a deleted team leaves no PTY
 *   no window shows; a context detach returns the same reason and ends none;
 * - a kind this build does not know (a newer version's) opens nothing, and one notice
 *   lists how many; a move posts none, since the item was live a moment ago;
 * - an item whose team was removed (`removed_team`) is closed, with one "team was removed"
 *   notice per team. One whose team is otherwise unavailable when it comes back, or once
 *   it is ready to open (archived, a malformed key, no org root, no teams), is not
 *   reopened, with one "team isn't available" notice per team.
 *
 * An item's journal seq (`boot-return.ts`) is marked applied once the item is open in
 * `main` (its open returned, now or from the queue) or can never open again (its team was
 * removed, and `main` sees it gone: deleted from its listed org, its org's last team deleted
 * this session (`team-removal.ts`), or its org detached). A
 * `removed_team` seq that comes before `main`'s own org refresh is held and applied when the
 * refresh shows the team gone. Every other item stays outstanding: the registry re-sends it
 * on each `window_main_state_applied`, and its notice shows once per launch.
 *
 * Any window can send `main` that event, so an event's seqs are claims: `main` keeps a seq
 * only when the registry's journal (`windowReturning`) holds it for that same item.
 */
import { toast } from "sonner";

import { tileKeysOn, tryOpenKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { logger } from "@/shared/lib/logger";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { scopeNameOf } from "@/shared/lib/scope-name";
import { resolveTeamContentContext } from "@/shared/lib/team-content-context";
import { teamDeletionInFlight, useOrgStore } from "@/shared/stores/org-store";
import { endTerminalSessions, useViewerStore } from "@/shared/stores/viewer-store";
import { windowReturning } from "@/tauri/commands";

import { firstNoticeOf, markSeqApplied } from "./boot-return";
import { canonicalItemKey, TAB_ITEM_KIND, TILE_ITEM_KIND, type ItemKey } from "./item-key";
import { resetDeletedTeamsForTests, teamWasDeleted } from "./team-removal";
import { terminalSessionOfTile } from "./tile-session";
import { tileKeyOfItem } from "./tile-tab-item";
import type { ItemsReturned } from "./window-slice";

/** The kinds `main` knows. A tab has an opener and a tile needs none; a workspace or notes
 *  item gets its branch with the window that shows it. */
const KNOWN_KINDS: ReadonlySet<string> = new Set([
  TAB_ITEM_KIND,
  "workspace",
  TILE_ITEM_KIND,
  "notes",
]);

/** The content repo `openFile` takes for `key`'s team, or `null` while the team's
 *  context is not ready. */
export function repoPathForItem(key: ItemKey): string | null {
  const content = contentOfItem(key);
  return content.kind === "ready" ? content.source.repoPath : null;
}

function contentOfItem(key: ItemKey) {
  const { orgs, discoveryComplete } = useOrgStore.getState();
  return resolveTeamContentContext(key.team, orgs, discoveryComplete);
}

/** Opens `key`'s tab now: with tiles on, a file opens as a tile tab where a tab opens;
 *  else (or with every tile full) pinned, or as the preview tab when it was one. */
export function openItemTab(key: ItemKey, repoPath: string, preview = false): void {
  const tileKey = tileKeysOn() ? tileKeyOfItem(key) : null;
  const opened = tileKey === null ? "off" : tryOpenKeyInTiles(key.team, tileKey);
  if (opened === "opened" || opened === "held") return;
  const store = useViewerStore.getState();
  const open = preview ? store.openFilePreview : store.openFile;
  open(key.team, repoPath, key.id, { keepLayout: true });
}

interface Waiting {
  key: ItemKey;
  preview: boolean;
  /** The newest journal seq received for the key. */
  seq: number | null;
}

/** Marks `seq` applied and schedules the save that confirms it: an item closed with its
 *  removed team changes no state that would save on its own. */
function applySeq(seq: number | null): void {
  markSeqApplied(seq);
  if (seq !== null) useViewerStore.getState().persistState();
}

/** Opens `item`'s tab and marks its seq applied; an open that throws leaves it outstanding. */
function openAndApply(item: Waiting, repoPath: string): void {
  try {
    openItemTab(item.key, repoPath, item.preview);
  } catch (e) {
    logger.warn("windows", `returned item ${item.key.id} did not open: ${String(e)}`);
    return;
  }
  applySeq(item.seq);
}

// Items whose team was not ready when they came back, opened when it becomes ready.
const waiting: Waiting[] = [];
let stopWatching: (() => void) | null = null;

function openWaiting(): void {
  const gone: ItemKey[] = [];
  for (const item of waiting.splice(0)) {
    const content = contentOfItem(item.key);
    if (content.kind === "ready") {
      openAndApply(item, content.source.repoPath);
    } else if (content.kind === "loading") {
      waiting.push(item);
    } else if (firstNoticeOf(item.seq)) {
      // `unavailable` and `no-teams` last until the org list changes: do not wait on them.
      gone.push(item.key);
    }
  }
  noticeUnavailable(gone);
  if (waiting.length === 0) {
    stopWatching?.();
    stopWatching = null;
  }
}

/** Opens `key` in its origin team, or queues it while that team is loading; `seq` is
 *  marked applied once it opens. A key queued again keeps the newest seq. A queued item is
 *  dropped, with the team-unavailable notice, if its team turns out unavailable or there
 *  are no teams. */
export function openWhenTeamReady(key: ItemKey, preview = false, seq: number | null = null): void {
  const repoPath = repoPathForItem(key);
  if (repoPath !== null) {
    openAndApply({ key, preview, seq }, repoPath);
    return;
  }
  logger.warn("windows", `returned item ${key.id} waits: ${key.team} is not ready`);
  const queued = waiting.find((w) => canonicalItemKey(w.key) === canonicalItemKey(key));
  if (!queued) waiting.push({ key, preview, seq });
  else if (seq !== null) queued.seq = seq;
  stopWatching ??= useOrgStore.subscribe(openWaiting);
}

/** Forgets every queued item. */
export function resetWaitingItemsForTests(): void {
  waiting.length = 0;
  stopWatching?.();
  stopWatching = null;
  removedPending = [];
  stopWatchingRemoved?.();
  stopWatchingRemoved = null;
  resetDeletedTeamsForTests();
}

function plural(n: number): string {
  return `${n} ${n === 1 ? "item" : "items"}`;
}

/** One notice per context repo of `keys`, worded by `say` with the repo's name. */
function noticePerScope(keys: readonly ItemKey[], say: (items: string, scope: string) => string) {
  const byScope = new Map<string, number>();
  for (const key of keys) {
    const scope = scopeNameOf(key.team);
    byScope.set(scope, (byScope.get(scope) ?? 0) + 1);
  }
  for (const [scope, n] of byScope) toast.info(say(plural(n), scope));
}

/** The notice for items closed because their context repo was removed. */
function noticeRemoved(keys: readonly ItemKey[]): void {
  noticePerScope(keys, (items, scope) => `Closed ${items} of ${scope}: it was removed`);
}

/** The notice for items not reopened because their context repo is unavailable. */
function noticeUnavailable(keys: readonly ItemKey[]): void {
  noticePerScope(
    keys,
    (items, scope) => `Couldn't reopen ${items} of ${scope}: it isn't available`,
  );
}

function teamIsGone(key: ItemKey): boolean {
  const { kind } = contentOfItem(key);
  return kind === "unavailable" || kind === "no-teams";
}

/** Whether `main` sees `key`'s team removed: once discovery is done, its org is not listed
 *  (detached), or it does not list the team and either lists others or this session deleted
 *  the team (an org's last team). An archived team, an org with no root and an org with no
 *  teams or only archived ones are not removed. */
function teamWasRemoved(key: ItemKey): boolean {
  const { orgs, discoveryComplete } = useOrgStore.getState();
  if (!discoveryComplete) return false;
  const { orgSlug, teamName } = parseTeamKey(key.team);
  if (teamName === null) return false;
  const org = orgs.find((o) => o.slug === orgSlug);
  if (!org) return true;
  if (org.teams.some((t) => t.name === teamName)) return false;
  return org.teams.length > 0 || teamWasDeleted(key.team);
}

// `removed_team` seqs whose team `main` still lists, applied once it sees the team removed.
let removedPending: { key: ItemKey; seq: number }[] = [];
let stopWatchingRemoved: (() => void) | null = null;

function applyRemovedPending(): void {
  const still = removedPending.filter((item) => !teamWasRemoved(item.key));
  for (const item of removedPending) if (!still.includes(item)) applySeq(item.seq);
  removedPending = still;
  if (removedPending.length === 0) {
    stopWatchingRemoved?.();
    stopWatchingRemoved = null;
  }
}

/** Applies a `removed_team` seq now if `main` sees the team removed, or once it does. */
function applyWhenRemoved(key: ItemKey, seq: number | null): void {
  if (teamWasRemoved(key)) {
    applySeq(seq);
    return;
  }
  if (seq === null || removedPending.some((item) => item.seq === seq)) return;
  removedPending.push({ key, seq });
  stopWatchingRemoved ??= useOrgStore.subscribe(applyRemovedPending);
}

/** The one applier of returned items: opens, closes or lists each by its kind and its
 *  team, and marks the seqs it may confirm (see above). */
export function applyReturnedItems({ items, reason, seqs, viaTile }: ItemsReturned): void {
  const removed: ItemKey[] = [];
  const ending: string[] = [];
  const unavailable: ItemKey[] = [];
  let newer = 0;
  items.forEach((key, i) => {
    const seq = seqs[i] ?? null;
    if (reason === "removed_team") {
      removed.push(key);
      // Only a deletion ends a session: a context detach returns the same reason.
      const session =
        key.kind === TILE_ITEM_KIND && teamDeletionInFlight(key.team)
          ? terminalSessionOfTile(key.id)
          : null;
      if (session !== null) ending.push(session);
      // The reason is the event's word: the seq goes only once `main` sees the team gone too.
      applyWhenRemoved(key, seq);
    } else if (
      key.kind === TILE_ITEM_KIND ||
      (viaTile !== undefined && key.kind === TAB_ITEM_KIND)
    ) {
      // Resolved at once, so `main`'s next flush confirms it and the registry stops re-sending it.
      applySeq(seq);
    } else if (!KNOWN_KINDS.has(key.kind)) {
      // A move shows no notice, so it leaves the notice for the next time the item is sent.
      if (reason !== "move" && firstNoticeOf(seq)) newer += 1;
    } else if (teamIsGone(key)) {
      if (firstNoticeOf(seq)) unavailable.push(key);
    } else if (key.kind === TAB_ITEM_KIND) {
      openWhenTeamReady(key, false, seq);
    }
    // A known kind with no opener in this build stays outstanding.
  });
  if (newer > 0) {
    toast.info(`Couldn't reopen ${plural(newer)} from a newer version`);
  }
  if (ending.length > 0) endTerminalSessions(ending, "end removed team's tile terminals");
  noticeRemoved(removed);
  noticeUnavailable(unavailable);
}

/** Each seq of `event` the journal holds for that same item; any other is dropped, its item
 *  applied with no seq. A failed read keeps none. */
async function withJournalSeqs(event: ItemsReturned): Promise<ItemsReturned> {
  if (event.seqs.every((seq) => seq === null)) return event;
  let journal = new Map<number, string>();
  try {
    journal = new Map(
      (await windowReturning()).map(({ seq, key }) => [seq, canonicalItemKey(key)]),
    );
  } catch (e) {
    logger.warn("windows", `returned items' seqs not checked: ${String(e)}`);
  }
  const seqs = event.items.map((key, i) => {
    const seq = event.seqs[i] ?? null;
    return seq !== null && journal.get(seq) === canonicalItemKey(key) ? seq : null;
  });
  return { ...event, seqs };
}

// Each event applies after the one before it.
let received: Promise<void> = Promise.resolve();

/** `window:items-returned` as `main` hears it: its seqs checked against the journal, then
 *  applied, in the order the events came. */
export function receiveItemsReturned(event: ItemsReturned): Promise<void> {
  received = received
    .then(async () => applyReturnedItems(await withJournalSeqs(event)))
    .catch((e: unknown) => logger.warn("windows", `returned items not applied: ${String(e)}`));
  return received;
}
