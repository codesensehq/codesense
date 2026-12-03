// SPDX-License-Identifier: MIT
/**
 * The source's side of a move (`src-tauri/src/windows/moves.rs`). On `window:hand-off`
 * the source refuses an item with an unsaved edit, flushes the frames the item hosts
 * within the budget, checks the move is still current, lets the item go, and acks `ok`
 * only if the item is gone. The registry commits on that ack; until then the source
 * still owns the item, so an abort (`window:move-aborted`) during the flush means the
 * item is never let go, and one after it takes the item back.
 *
 * `main` lets a tab go through `closeTab`, which refuses a tab that became dirty during
 * the flush with its own toast (the abort shows none, `shown-refusals.ts`) and retires
 * every frame the tab hosts; an abort reopens it where it was (a tab
 * that was not open appends), as the preview tab if it was one. With tiles on, a file tile's tab
 * lets go through the tiles' close and an abort puts it back in its cell. A
 * satellite hands its renderer `handed-off`, which retires the frame; an abort renders
 * the item again.
 *
 * A `layout` key is an open of a workspace or group file in a new window (`window_open`): the
 * window lets it go unless a tile it shows of that file turned busy (`hand-off-layout.ts`), and
 * nothing of it is taken back, since the registry changes only at the commit.
 */
import { flushFramesWhere, type LiveFrame } from "@/features/dashboard/lib/frame-lifecycle";
import { frameOf } from "@/features/dashboard/lib/frame-of";
import {
  holdsTileTab,
  letTileTabGo,
  takeTileTabBack,
  tileKeysOn,
} from "@/features/viewer/lib/tile-key-actions";
import { logger } from "@/shared/lib/logger";
import {
  readTeamKeyed,
  updateTeamKeyed,
  useViewerStore,
  type TabState,
} from "@/shared/stores/viewer-store";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";

import { canonicalItemKey, LAYOUT_ITEM_KIND, TILE_ITEM_KIND, type ItemKey } from "./item-key";
import { openItemTab, openWhenTeamReady, repoPathForItem } from "./items-returned";
import { markRefusalShown, takeRefusalShown } from "./shown-refusals";
import { tileKeyOfItem } from "./tile-tab-item";
import type {
  AbortReason,
  AckOutcome,
  HandOffAck,
  HandOffRequest,
  MoveAborted,
  MoveOrigin,
} from "./window-slice";

/** How a window lets an item go and takes it back. `R` is what `record` keeps for a
 *  take-back. */
export interface HandOffSide<R = unknown> {
  /** Runs when the hand-off arrives, before the flush. */
  record?(key: ItemKey): R;
  /** Lets the flushed item go: true once it is gone, else why it stays. */
  letGo(key: ItemKey, recorded: R | undefined, origin?: MoveOrigin): true | AbortReason;
  /** The move aborted after `letGo`: show the item again. */
  takeBack(key: ItemKey, recorded: R | undefined): void;
  /** Answers before the flush: a reason refuses at once, `now` lets go with nothing to flush.
   *  Without it an unsaved edit refuses `dirty`. */
  before?(key: ItemKey, origin: MoveOrigin): AbortReason | "now" | null;
  /** The frames the item hosts; without it, the frames showing the item's path. */
  framesOf?(key: ItemKey): (frame: LiveFrame) => boolean;
  /** The move committed after `letGo`. */
  committed?(key: ItemKey, recorded: R | undefined): void;
}

/** How a window lets a workspace or group file go to a new window. */
export interface LayoutHandOff {
  /** True when the file can go now, else why it stays (a tile of it turned dirty). */
  letGo(key: ItemKey): Promise<true | AbortReason>;
  /** The file shows in the new window now. */
  committed?(key: ItemKey): void;
}

export interface HandOff {
  onHandOff(request: HandOffRequest): Promise<void>;
  onAborted(event: MoveAborted): void;
}

/** Whether `key` has an unsaved edit in this window. */
export function isItemDirty(key: ItemKey): boolean {
  return readTeamKeyed(useViewerStore.getState().editingDirtyPaths, key.team, []).includes(key.id);
}

interface SourceMove {
  key: ItemKey;
  origin: MoveOrigin;
  side: HandOffSide<unknown>;
  recorded?: unknown;
  released: boolean;
}

/** `side` lets go of the window's tabs; `tile`, when given, of its tile bodies; `layout` of a
 *  workspace or group file it shows (without it, the window shows none and lets go at once). */
export function createHandOff<R>(
  side: HandOffSide<R>,
  ack: (ack: HandOffAck) => Promise<AckOutcome>,
  tile?: HandOffSide<unknown>,
  layout?: LayoutHandOff,
): HandOff {
  // The moves this window is the source of, by moveId, until they commit or abort.
  const moves = new Map<string, SourceMove>();
  const takeBack = (moveId: string, move: SourceMove) => {
    if (moves.get(moveId) !== move) return;
    moves.delete(moveId);
    if (move.released) move.side.takeBack(move.key, move.recorded);
  };
  const answer = async (reply: HandOffAck, move?: SourceMove) => {
    if (!reply.ok) moves.delete(reply.moveId);
    try {
      const outcome = await ack(reply);
      // A bring or a claim's source hears no abort: an ack that did not commit ends it here.
      if (outcome !== "committed") {
        if (move && move.origin !== "push") takeBack(reply.moveId, move);
        return;
      }
      moves.delete(reply.moveId);
      move?.side.committed?.(move.key, move.recorded);
    } catch (e) {
      logger.warn("windows", `hand-off ack for ${reply.moveId} not sent: ${String(e)}`);
      // The registry never heard the let-go, so the item stays here.
      if (move) takeBack(reply.moveId, move);
    }
  };
  return {
    async onHandOff({ key, moveId, budgetMs, origin }) {
      if (key.kind === LAYOUT_ITEM_KIND) {
        const gone = layout ? await layout.letGo(key) : true;
        if (gone !== true) return answer({ moveId, ok: false, reason: gone });
        const letGo: HandOffSide<unknown> = {
          letGo: () => true,
          takeBack: () => {},
          committed: (k) => layout?.committed?.(k),
        };
        const move: SourceMove = { key, origin, side: letGo, released: true };
        moves.set(moveId, move);
        return answer({ moveId, ok: true }, move);
      }
      takeRefusalShown(key);
      const by = (key.kind === TILE_ITEM_KIND && tile ? tile : side) as HandOffSide<unknown>;
      const early = by.before ? by.before(key, origin) : isItemDirty(key) ? "dirty" : null;
      if (early !== null && early !== "now") return answer({ moveId, ok: false, reason: early });
      const recorded = by.record?.(key);
      const move: SourceMove = { key, origin, side: by, recorded, released: false };
      moves.set(moveId, move);
      if (early === null) {
        await flushFramesWhere(
          by.framesOf?.(key) ?? ((f) => frameOf(f, key.team, key.id)),
          budgetMs,
        );
      }
      // An abort during the flush ends the move: the item stays.
      if (moves.get(moveId) !== move) return;
      const gone = by.letGo(key, move.recorded, origin);
      if (gone !== true) return answer({ moveId, ok: false, reason: gone });
      move.released = true;
      return answer({ moveId, ok: true }, move);
    },
    onAborted({ moveId }) {
      const move = moves.get(moveId);
      if (move) takeBack(moveId, move);
    },
  };
}

const tabsOf = (team: string): TabState[] =>
  readTeamKeyed(useViewerStore.getState().openTabs, team, []);

/** Where a tab was when its hand-off arrived. */
interface TabPlace {
  index: number;
  activePath: string | undefined;
  /** The team's content repo when the hand-off arrived, so a team that stops being ready
   *  before an abort still gets its tab back. */
  repoPath: string | null;
  /** The tab was the preview tab. */
  preview: boolean;
  /** With tiles on, the tile tab the item is held by, and once let go what puts it back. */
  tile?: { key: string; entry: ClosedEntry | null };
}

/** Marks `key`'s tab as the preview tab again. */
function repreview(key: ItemKey): void {
  useViewerStore.setState((s) => ({
    openTabs: updateTeamKeyed(
      s.openTabs,
      key.team,
      tabsOf(key.team).map((t) => (t.path === key.id ? { ...t, preview: true } : t)),
    ),
  }));
}

/** The tile tab `key` is held by in its team's tiles, with tiles on; null for none. */
function heldTileKey(key: ItemKey): string | null {
  const tileKey = tileKeysOn() ? tileKeyOfItem(key) : null;
  return tileKey !== null && holdsTileTab(key.team, tileKey) ? tileKey : null;
}

/** `main`'s side: the item is a viewer tab, or with tiles on a file tile's tab. A tile tab lets
 *  go through the tiles' own close and comes back where it was (`letTileTabGo`,
 *  `takeTileTabBack`); with tiles off nothing here changes. */
export function mainTabSide(): HandOffSide<TabPlace> {
  return {
    record(key) {
      const tabs = tabsOf(key.team);
      const index = tabs.findIndex((t) => t.path === key.id);
      const tileKey = heldTileKey(key);
      return {
        index,
        activePath: useViewerStore.getState().activeTab[key.team],
        repoPath: repoPathForItem(key),
        preview: tabs[index]?.preview === true,
        ...(tileKey === null ? {} : { tile: { key: tileKey, entry: null } }),
      };
    },
    letGo(key, place) {
      if (place?.tile) {
        // The tiles' close asks nothing, so an edit begun during the flush keeps the tab here.
        if (isItemDirty(key)) return "dirty";
        place.tile.entry = letTileTabGo(key.team, place.tile.key);
        // No tile holds it now: the user closed it during the flush.
        return place.tile.entry !== null || "gone";
      }
      const repoPath = place?.repoPath ?? repoPathForItem(key) ?? "";
      useViewerStore.getState().closeTab(key.team, repoPath, key.id);
      const gone = !tabsOf(key.team).some((t) => t.path === key.id);
      // `closeTab` refused the tab, which turned dirty during the flush, with its own toast.
      if (!gone) markRefusalShown(key);
      return gone || "dirty";
    },
    takeBack(key, place) {
      if (place?.tile) {
        const { entry } = place.tile;
        if (entry && takeTileTabBack(key.team, entry)) return;
        // Its place is gone: it opens where a tab opens now.
        const repoPath = place.repoPath ?? repoPathForItem(key);
        if (repoPath === null) openWhenTeamReady(key, place.preview);
        else openItemTab(key, repoPath, place.preview);
        return;
      }
      // `record` always runs on this side. Not open at hand-off (the user closed it during
      // the flush): nothing to give back.
      if (!place || place.index < 0) return;
      const repoPath = place.repoPath ?? repoPathForItem(key);
      if (repoPath === null) {
        // Queued until the team is ready; it comes back without its old position.
        openWhenTeamReady(key, place.preview);
        return;
      }
      openItemTab(key, repoPath, place.preview);
      const store = useViewerStore.getState();
      const tabs = tabsOf(key.team);
      const from = tabs.findIndex((t) => t.path === key.id);
      if (from >= 0 && from !== place.index) {
        store.reorderTab(key.team, from, Math.min(place.index, tabs.length - 1));
        // A reorder pins a preview tab; this one is going back as it was.
        if (place.preview) repreview(key);
      }
      const active = place.activePath;
      if (active !== undefined && active !== key.id && tabs.some((t) => t.path === active)) {
        store.setActiveTab(key.team, repoPath, active);
      }
    },
  };
}

/** The items a satellite has let go of while their move is in flight. */
export interface ReleasedItems {
  has(key: ItemKey): boolean;
  /** Changes whenever the set does, for `useSyncExternalStore`. */
  snapshot(): ReadonlySet<string>;
  subscribe(onChange: () => void): () => void;
  /** Forgets every released item the slice no longer holds (its move committed). */
  keepOnly(items: readonly ItemKey[]): void;
  /** A satellite's side: letting go marks the item released, taking back unmarks it. */
  side: HandOffSide<void>;
}

export function createReleasedItems(): ReleasedItems {
  let released: ReadonlySet<string> = new Set();
  const listeners = new Set<() => void>();
  const change = (next: ReadonlySet<string>) => {
    released = next;
    for (const listener of listeners) listener();
  };
  return {
    has: (key) => released.has(canonicalItemKey(key)),
    snapshot: () => released,
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    keepOnly(items) {
      const held = new Set(items.map(canonicalItemKey));
      if ([...released].every((k) => held.has(k))) return;
      change(new Set([...released].filter((k) => held.has(k))));
    },
    side: {
      letGo(key) {
        change(new Set([...released, canonicalItemKey(key)]));
        return true;
      },
      takeBack(key) {
        const next = new Set(released);
        next.delete(canonicalItemKey(key));
        change(next);
      },
    },
  };
}
