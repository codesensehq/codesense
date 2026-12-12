// SPDX-License-Identifier: MIT
/**
 * The shared move commands: "Move to New Window" and "Move into Main Window" for any item.
 * The context menu, the palette and the shortcuts all come here, so the `tiles` flag is
 * checked in one place and a refusal reads the same wherever it shows.
 *
 * A move is one `window_move_item` call. The registry raises and focuses the target once
 * the move commits, so a commit shows nothing here. An abort arrives at this window as
 * `window:move-aborted` and shows as a toast; `hand-off.ts` keeps the item in place. A
 * refusal this window has shown already for the move (`closeTab`'s, for a tab that turned
 * dirty during the hand-off) adds no second toast.
 *
 * A refusal found before the move (the `window_can_move_bodies` answer, passed in as
 * `check`) disables the entry with its text, and running it anyway shows that text as the
 * toast without calling `window_move_item`. A terminal's refusal carries its own text from
 * the terminal check; every other reason's text is in `refusalText`. A tab that can't render
 * outside `main` (`isRehydratable`, or a context worktree's file) or has an unsaved edit (`isItemDirty`) is refused here too,
 * before any check (`moveRefusal`).
 *
 * A tab's refusal reads "Couldn’t move ‹name›: ‹reason›" (`TAB_REASONS`), or "Couldn’t move
 * ‹name›" for a reason with no row; a tile's and a group's keep the texts below.
 *
 * `openInMain` is a satellite's open: a satellite holds one item, so a file it opens goes to
 * `main` through `window_open_in_main`, which is sent the path relative to the team's content
 * root (`main` shows itself and opens it).
 */
import { toast } from "sonner";

import { currentWebviewWindow, isMainWindow } from "@/shared/lib/current-window";
import { inContextWorktree } from "@/shared/lib/file-source";
import { relative } from "@/shared/lib/path";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { windowMoveItem, windowOpenInMain, windowTeamContentRoot } from "@/tauri/commands";

import { canMoveBodies } from "./bring-body";
import { itemKeyForTab, itemName, LAYOUT_ITEM_KIND, TAB_ITEM_KIND, type ItemKey } from "./item-key";
import { isItemDirty } from "./hand-off";
import { isRehydratable, NOT_REHYDRATABLE_TEXT } from "./rehydratable";
import { takeRefusalShown } from "./shown-refusals";
import { MOVE_ABORTED_EVENT, type MoveAborted, type MoveStart } from "./window-slice";

export const MOVE_TO_NEW_WINDOW = "Move to New Window";
export const MOVE_INTO_MAIN_WINDOW = "Move into Main Window";

/** One item's answer from `window_can_move_bodies`. `text` is set when the refusing check
 *  wrote its own, as the terminal check does. */
export interface CanMoveResult {
  key: ItemKey;
  ok: boolean;
  reason?: string;
  text?: string;
}

export interface MoveOptions {
  /** The up-front check's answers for the item, or for each tile of a group. */
  check?: readonly CanMoveResult[];
}

export interface MoveEntry {
  id: "move-to-new-window" | "move-into-main-window";
  label: string;
  /** Set when the move is refused; the entry shows disabled with this text. */
  disabledReason?: string;
  run(): Promise<void>;
}

/** A tab's reasons, after "Couldn’t move ‹name›: ". */
const TAB_REASONS = new Map([
  ["no_ack", "the other window didn’t answer"],
  ["timeout", "the other window didn’t answer"],
  ["dirty", "it has an unsaved edit; finish or discard it first"],
  ["moving", "it is already moving"],
  ["not_rehydratable", "this tab can’t be reopened in another window"],
  ["window_failed", "the new window didn’t open"],
  ["persist_failed", "the move couldn’t be saved"],
  ["stale", "it changed; try again"],
  ["gone", "it was closed"],
]);

/** The text a refusal or an abort shows for `key`, or `null` for one that shows nothing. */
function refusalText(reason: string, key: ItemKey, name = itemName(key)): string | null {
  if (key.kind === TAB_ITEM_KIND && reason !== "occupied") {
    const why = TAB_REASONS.get(reason);
    return why ? `Couldn’t move ${name}: ${why}` : `Couldn’t move ${name}`;
  }
  switch (reason) {
    case "self":
    case "tiles_off":
      return null;
    case "dirty":
      return `${name} has an unsaved edit; finish or discard it first`;
    case "moving":
    case "pending_target":
      return `${name} is already moving`;
    case "no_ack":
      return `Couldn’t move ${name}: the other window didn’t answer`;
    case "timeout":
    case "window_failed":
      return `Couldn’t move ${name}: the new window didn’t open`;
    case "occupied":
      return "That window already has an item open";
    case "gone":
    case "unknown_target":
      return `Couldn’t move ${name}: the other window closed`;
    case "persist_failed":
      return `Couldn’t move ${name}: windows couldn’t be saved`;
    default:
      return `Couldn’t move ${name}`;
  }
}

/** Shows a move's refusal of `key`: the refusing check's own `text`, else the reason's, with the
 *  item called `name`. A reason with no text shows nothing. */
export function showMoveRefusal(key: ItemKey, reason: string, text?: string, name?: string): void {
  const shown = text ?? refusalText(reason, key, name);
  if (shown) toast.error(shown);
}

/** The first refusal's text in `check`, or `null` when every answer passes. */
function checkRefusal(check: readonly CanMoveResult[], key: ItemKey): string | null {
  const refused = check.find((result) => !result.ok);
  if (!refused) return null;
  return refused.text ?? refusalText(refused.reason ?? "", key);
}

/** The entries to offer for `key` in this window: none with the `tiles` flag off. */
export async function moveEntries(key: ItemKey, options: MoveOptions = {}): Promise<MoveEntry[]> {
  if (!(await tilesEnabled())) return [];
  const disabledReason = moveRefusal(key, options) ?? undefined;
  const entries: MoveEntry[] = [
    {
      id: "move-to-new-window",
      label: MOVE_TO_NEW_WINDOW,
      disabledReason,
      run: async () => void (await moveItemToNewWindow(key, options)),
    },
  ];
  if (!isMainWindow()) {
    entries.push({
      id: "move-into-main-window",
      label: MOVE_INTO_MAIN_WINDOW,
      disabledReason,
      run: async () => void (await moveItemToMain(key, options)),
    });
  }
  return entries;
}

/** Moves `key` into a new window. `null` when nothing was asked of the registry. */
export function moveItemToNewWindow(
  key: ItemKey,
  options: MoveOptions = {},
): Promise<MoveStart | null> {
  return moveItemTo(key, "new", options);
}

/** Moves `key` into the main window. `null` when nothing was asked of the registry. */
export function moveItemToMain(key: ItemKey, options: MoveOptions = {}): Promise<MoveStart | null> {
  return moveItemTo(key, "main", options);
}

/** Moves `key` into the window labelled `to`, or into a new one for `"new"`. `null` when
 *  nothing was asked of the registry. */
export async function moveItemTo(
  key: ItemKey,
  to: string,
  options: MoveOptions = {},
): Promise<MoveStart | null> {
  if (!(await tilesEnabled())) return null;
  const name = itemName(key);
  const refused = moveRefusal(key, options);
  if (refused) {
    toast.error(refused);
    return null;
  }
  // The up-front check; a failed one leaves the move's own checks to refuse it.
  let upFrontRefusal: string | null = null;
  try {
    upFrontRefusal = checkRefusal(await canMoveBodies([key], to), key);
  } catch {
    // Not a refusal: the move itself still checks.
  }
  if (upFrontRefusal) {
    toast.error(upFrontRefusal);
    return null;
  }
  await listenForAborts();
  let start: MoveStart;
  try {
    start = await windowMoveItem(key, to);
  } catch {
    toast.error(`Couldn’t move ${name}`);
    return null;
  }
  if (start.status === "refused") {
    const text = refusalText(start.reason, key);
    if (text) toast.error(text);
  }
  return start;
}

/** Why `key` can't move now, or `null`; a menu row shows it disabled with this text. */
export function moveRefusal(key: ItemKey, options: MoveOptions = {}): string | null {
  if (key.kind === TAB_ITEM_KIND && !isRehydratable(key.id)) return NOT_REHYDRATABLE_TEXT;
  // A satellite loads no worktree roster, so a worktree's file would resolve against its team.
  if (key.kind === TAB_ITEM_KIND && inContextWorktree(key.id)) return NOT_REHYDRATABLE_TEXT;
  if (key.kind === TAB_ITEM_KIND && isItemDirty(key)) return refusalText("dirty", key);
  return options.check ? checkRefusal(options.check, key) : null;
}

let abortListener: Promise<unknown> | null = null;

/** Starts listening for this window's aborts once, before its first move. */
function listenForAborts(): Promise<unknown> {
  abortListener ??= currentWebviewWindow()
    .listen<MoveAborted>(MOVE_ABORTED_EVENT, ({ payload }) => {
      // An open in a new window shows its end from `window_open`'s answer.
      if (payload.key.kind === LAYOUT_ITEM_KIND) return;
      if (takeRefusalShown(payload.key)) return;
      const text = refusalText(payload.reason, payload.key);
      if (text) toast.error(text);
    })
    .catch(() => {
      abortListener = null;
    });
  return abortListener;
}

const contentRoots = new Map<string, Promise<string>>();
const knownRoots = new Map<string, string>();

/** The content root of the team key `team`, asked of Rust once per team: a satellite runs
 *  no org discovery. Rejects for a team Rust doesn't know, and asks again next time. */
export function teamContentRoot(team: string): Promise<string> {
  let root = contentRoots.get(team);
  if (!root) {
    root = windowTeamContentRoot(team);
    contentRoots.set(team, root);
    root.then(
      (path) => knownRoots.set(team, path),
      () => contentRoots.delete(team),
    );
  }
  return root;
}

/** The content root `teamContentRoot` has answered for `team`, if it has. */
export function knownTeamContentRoot(team: string): string | undefined {
  return knownRoots.get(team);
}

export interface OpenInMainOptions {
  /** The team key. */
  team: string;
  /** The file's absolute path, inside the team's content root. */
  path: string;
  edit?: boolean;
  openInNewTab?: boolean;
  hash?: string;
}

/** Opens a file in `main`, from a satellite. A refusal shows one toast. */
export async function openInMain({ team, path, ...options }: OpenInMainOptions): Promise<void> {
  const name = itemName(itemKeyForTab(team, { path }));
  let root: string;
  try {
    root = await teamContentRoot(team);
  } catch {
    toast.error(`Couldn’t open ${name}: its context repo isn’t available`);
    return;
  }
  const inside = relative(root, path);
  if (!inside) {
    toast.error(`Couldn’t open ${name}`);
    return;
  }
  try {
    await windowOpenInMain({ team, path: inside, ...options });
  } catch {
    toast.error(`Couldn’t open ${name}`);
  }
}

export function resetMoveCommandsForTests(): void {
  abortListener = null;
  contentRoots.clear();
  knownRoots.clear();
}
