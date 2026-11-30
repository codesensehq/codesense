// SPDX-License-Identifier: MIT
/** Wire types of the window registry (`src-tauri/src/windows/registry.rs`). */
import type { ItemKey } from "./item-key";

/** The event a window's new slice arrives on. */
export const WINDOW_SLICE_EVENT = "window:slice";

type WindowKind = "main" | "satellite";

/** The item a pending move's target waits for, and the window it comes from. */
interface Incoming {
  key: ItemKey;
  fromNumber: number;
}

/** One window's entry, as that window reads it. */
export interface WindowSlice {
  label: string;
  kind: WindowKind;
  /** The window's number: 1 for `main`, the lowest free from 2 for a satellite. */
  number: number;
  /** Bumped on every change; a window ignores a slice older than the one it holds. */
  version: number;
  /** An opaque Layout id, or `null` (a satellite then shows its one item full-window). */
  layoutRef: string | null;
  items: ItemKey[];
  pending: boolean;
  /** A pending move's target only. */
  incoming?: Incoming;
  /** `main`'s slice only: every satellite-owned key (canonical string) → its owner. */
  owners?: Record<string, string>;
}

/** `focused` names the window that already held the Layout and was focused instead. */
export interface SetLayoutOutcome {
  focused: string | null;
}

/** To a move's source: flush the item, let it go and ack (`src-tauri/src/windows/moves.rs`). */
export const HAND_OFF_EVENT = "window:hand-off";

/** To a move's source: the move ended without a commit. */
export const MOVE_ABORTED_EVENT = "window:move-aborted";

/** To `main`: items it owns again, to open. */
export const ITEMS_RETURNED_EVENT = "window:items-returned";

export interface HandOffRequest {
  key: ItemKey;
  moveId: string;
  /** How long the source may take to flush and let go. */
  budgetMs: number;
}

/** Why `window_move_item` refused a move; a kind check may add its own. */
export type MoveRefusal =
  | "stale"
  | "moving"
  | "pending_target"
  | "self"
  | "unknown_target"
  | "occupied"
  | "tiles_off"
  | "window_failed"
  | (string & {});

/** Why a move ended without a commit; `abort_all_moves` passes its caller's own. */
export type AbortReason = "dirty" | "gone" | "timeout" | "no_ack" | (string & {});

export interface MoveAborted {
  key: ItemKey;
  moveId: string;
  reason: AbortReason;
}

/** Why items came back to `main`: a window going away (`returns.rs` `ReturnReason`), or a
 *  move that brought one back (`move`). */
type ReturnReason =
  | "close"
  | "crash"
  | "boot"
  | "failed_restore"
  | "profile_switch"
  | "removed_team"
  | "repo_removed"
  | "move";

export interface ItemsReturned {
  items: ItemKey[];
  reason: ReturnReason;
  /** Each item's journal seq, parallel to `items`; `null` for an item with no entry. */
  seqs: (number | null)[];
}

export interface HandOffAck {
  moveId: string;
  ok: boolean;
  /** A refused hand-off's reason; the registry reads `dirty` when there is none. */
  reason?: AbortReason;
}

/** The answer to `window_move_item`. */
export type MoveStart =
  | { status: "started"; moveId: string; target: string }
  | { status: "refused"; reason: MoveRefusal };

export type AckOutcome = "committed" | "aborted" | "ignored";

/** `window_remap_item`'s answer. `moving`: a move holds the key, so ask again on an owner-map
 *  change for at most `retryMs`. `collision`: the satellite `label` already holds the new key;
 *  the remapped item was closed and `label` focused. */
export type RemapOutcome =
  | { status: "remapped" }
  | { status: "notHeld" }
  | { status: "moving"; retryMs: number }
  | { status: "collision"; label: string };
