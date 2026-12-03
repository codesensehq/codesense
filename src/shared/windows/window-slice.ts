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
  /** What the window will show, when the key's id is no name (a workspace or group file). */
  name?: string;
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
  /** Every satellite-owned key (canonical string) → its owner, in every window's slice. */
  owners?: Record<string, string>;
  /** The app has not hidden the window; a minimized window is shown. */
  shown?: boolean;
  /** The tiles whose bodies this window owns and another window claims (sorted). */
  claimed?: string[];
  /** The window renders a workspace or group (set on a satellite's first Layout, kept). */
  shell?: boolean;
  /** The context repo (org slug) the window is on; `null` before one is known. */
  repo?: string | null;
  /** For this window's repo: each workspace or group id another window shows → its label. */
  shownIn?: Record<string, string>;
}

/** Why `window_set_layout` changed nothing without naming a holder. */
type LayoutRefusal = "noRepo" | "moving" | "closing" | "frozen";

/** `focused` names the window that already shows the Layout (focused unless the ask was
 *  `auto`); `pending` a pending window that holds it; `refused` any other refusal. */
export interface SetLayoutOutcome {
  focused: string | null;
  pending?: string;
  refused?: LayoutRefusal;
}

/** To a move's source: flush the item, let it go and ack (`src-tauri/src/windows/moves.rs`). */
export const HAND_OFF_EVENT = "window:hand-off";

/** To a move's source: the move ended without a commit. */
export const MOVE_ABORTED_EVENT = "window:move-aborted";

/** To `main`: items it owns again, to open. */
export const ITEMS_RETURNED_EVENT = "window:items-returned";

/** Who asked for a move: its owner (`push`), a window pulling a body to itself (`bring`, Bring
 *  here) or a window about to show it (`claim`). */
export type MoveOrigin = "push" | "bring" | "claim";

export interface HandOffRequest {
  key: ItemKey;
  moveId: string;
  /** How long the source may take to flush and let go. */
  budgetMs: number;
  origin: MoveOrigin;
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
  | "held"
  | (string & {});

/** How a claim ended (`window_claim_item`): the body is here, the claim waits on an event, or
 *  it never will. */
export type ClaimEnd =
  | { status: "committed" }
  | { status: "already_here" }
  | { status: "pending"; reason: AbortReason }
  | { status: "refused"; reason: MoveRefusal; text?: string };

/** Why a move ended without a commit; `abort_all_moves` passes its caller's own. */
export type AbortReason = "dirty" | "visible" | "gone" | "timeout" | "no_ack" | (string & {});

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
  /** Set on a Bring here of a tile's live body that a `tab` key held: the tile that asked.
   *  `main` mounts the body through its tile host and opens no file tab. */
  viaTile?: string;
}

export interface HandOffAck {
  moveId: string;
  ok: boolean;
  /** A refused hand-off's reason; the registry reads `dirty` when there is none. */
  reason?: AbortReason;
}

/** How `window_bring_item` ended: the body is here, or it stayed with its owner and why. */
export type BringEnd =
  | { status: "committed" }
  | { status: "already_here" }
  | { status: "refused"; reason: MoveRefusal | AbortReason; text?: string };

/** The answer to `window_move_item`. */
export type MoveStart =
  | { status: "started"; moveId: string; target: string }
  /** `text` is set when the refusing check wrote its own, as the terminal check does. */
  | { status: "refused"; reason: MoveRefusal; text?: string }
  /** A bring or a claim whose body is already in the target. */
  | { status: "already_here" };

export type AckOutcome = "committed" | "aborted" | "ignored";

/** The answer to `window_open`. Every answer but `opened` leaves no new window and the caller
 *  as it was. */
export type WindowOpenResult =
  | { opened: string }
  | { focused: string }
  | { pending: string }
  | { refused: { key?: ItemKey; reason: string; text?: string } }
  | { timedOut: { reason: "timeout" | "no_ack" } }
  | { aborted: { reason: string } }
  | "repoNotAttached"
  | "notFound"
  | "frozen"
  | "flagOff";

/** `window_remap_item`'s answer. `remapped` covers a move carrying the key: the move takes
 *  the new key. `collision`: the satellite `label` already holds the new key; the remapped
 *  item was closed and `label` focused. */
export type RemapOutcome =
  | { status: "remapped" }
  | { status: "notHeld" }
  | { status: "collision"; label: string };
