// SPDX-License-Identifier: MIT
/**
 * The right bar's state: this window's pins (tile keys, kept by the group store behind
 * `window-pins.ts`, which holds at most `WINDOW_PINS_MAX`), the pin the bar shows, the pin used
 * last (⌘J shows it again), whether the bar is folded and opened over the tiles, and where focus
 * goes back when that overlay closes.
 *
 * Whether the docked bar is open is the viewer store's `rightPaneOpen`, the fact the flag-off
 * right pane keeps too; the fold and the overlay are drawn only and never saved. Every pin change
 * is one write of the whole list, and the bar shows a change only once the store has kept it.
 * Nothing here reads the tiles flag: the bar (`pinned-edge.tsx`) does, and draws nothing with it
 * off. Under the right slot there is no bar, and this module holds the openers that put its
 * Inbox, Notes and Foreman in the tiles (`openInboxWherever`, `openNotesWherever`,
 * `openForemanWherever`).
 */
import { create } from "zustand";

import { openForemanIn } from "@/features/foreman/open-foreman";
import { orgOfTileKey } from "@/features/groups/landing";
import { noteTileKey, noteToShow, openNoteTile } from "@/features/notes/lib/open-note";
import { isRightSlot } from "@/features/viewer/lib/terminal-column";
import {
  closeKeyInTiles,
  isKeyInTiles,
  openKeyInTiles,
  placeKeysInTiles,
  scopeHoldingKeyId,
  tileNameOf,
} from "@/features/viewer/lib/tile-key-actions";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { currentWindowLabel } from "@/shared/lib/current-window";
import { getActiveTeamKey, parseTeamKey } from "@/shared/lib/team-key";
import { flushGroupCommits } from "@/shared/stores/layout-store-client";
import { useOrgStore } from "@/shared/stores/org-store";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { readWindowPins, WINDOW_PINS_MAX, writeWindowPins } from "@/shared/stores/window-pins";
import { tileKeyOf, tileKindOf } from "@/shared/tiling/tile-kinds";
import { listenScoped } from "@/shared/windows/listen-scoped";
import { WINDOW_PINS_CHANGED_EVENT, type WindowPinsChangedPayload } from "@/tauri/events";

import { RIGHT_AREA, revealRightArea } from "./right-area";
import { useSlotAreas } from "../slots/slot-areas";

/** The status line a refused pin posts once the bar holds the most it can. */
export const BAR_FULL_LINE = `The right bar holds ${WINDOW_PINS_MAX} pins. Unpin one to add another.`;

/** The status line an empty bar's toggle posts when the store refuses the defaults. */
export const BAR_RESTORE_REFUSED_LINE = "Couldn't pin Inbox and Notes to the right bar.";

/** The status line's key and text while the bar is folded: one key, so a window dragged back and
 *  forth across the fold replaces the line rather than repeating it. */
export const BAR_FOLD_KEY = "right-bar-fold";
export const BAR_FOLD_LINE =
  "Right bar folded: the window is too narrow to dock it. Below 530 px it opens over your tiles.";

/** The toggle's tooltip and name while the bar is folded. */
export const BAR_FOLDED_TOGGLE = "Open over the tiles: window too narrow to dock";

/** What the folded bar's overlay announces as it opens. */
export const BAR_OVERLAY_LINE = "Right bar open over your tiles. Esc or a click outside closes it.";

interface PinnedEdgeState {
  /** This window's pins, in order, as the store last kept them. */
  pins: string[];
  /** The pins have been read once: before that, where a pin sits is not known yet. */
  loaded: boolean;
  /** The pin the bar shows, or null. */
  open: string | null;
  /** The pin the bar showed last. */
  lastUsed: string | null;
  /** The bar row is too narrow to dock the bar: drawn only, never saved. */
  folded: boolean;
  /** The folded bar is open over the tiles. */
  overlay: boolean;
  /** What held focus when the overlay opened. */
  returnFocus: HTMLElement | null;
}

export const usePinnedEdge = create<PinnedEdgeState>(() => ({
  pins: [],
  loaded: false,
  open: null,
  lastUsed: null,
  folded: false,
  overlay: false,
  returnFocus: null,
}));

/** The pins a window's bar holds until the person empties it: its org's Inbox and the scratch
 *  Notes. */
export const defaultPins = (org: string) => [`inbox:${org}`, "notes:scratch"];

/** Where a window records that the person emptied its bar for `org`. Only the person's own write
 *  of an empty list sets it, so a store that reads empty on its own (a lost or moved file, another
 *  profile) never counts as emptied, and the defaults come back there. */
const emptiedKey = (org: string) => `codesense.pinned-edge.emptied:${org}:${currentWindowLabel()}`;

/** Whether the person emptied this window's bar for `org`, so an empty read stays empty. */
export const emptiedByPerson = (org: string) => localStorage.getItem(emptiedKey(org)) !== null;

/** Records a kept write of `keys` for the active org: an empty list is the person emptying the
 *  bar, and any pin clears that. */
function recordEmptied(keys: string[]) {
  const org = useOrgStore.getState().activeOrgSlug;
  if (org === null) return;
  if (keys.length === 0) localStorage.setItem(emptiedKey(org), "1");
  else localStorage.removeItem(emptiedKey(org));
}

/** Reads this window's pins into the bar. */
export async function loadPins(): Promise<string[]> {
  const pins = await readWindowPins();
  keep(pins);
  usePinnedEdge.setState({ loaded: true });
  return pins;
}

/** Reads this window's pins again each time a rename rewrites `org`'s pins; returns the stop. */
export function followPinRewrites(org: string): () => void {
  // No event bus (a plain browser, a test): nothing to follow.
  const sub = listenScoped<WindowPinsChangedPayload>(
    WINDOW_PINS_CHANGED_EVENT,
    "every-window",
    (event) => {
      if (event.payload.org === org) void loadPins().catch(() => {});
    },
  ).catch(() => () => {});
  return () => void sub.then(safeUnlisten).catch(() => {});
}

/** Replaces this window's pins with `keys` in one write; false when the store refuses it, with
 *  the status line saying so when the bar is full. */
export async function replacePins(keys: string[]): Promise<boolean> {
  const result = await writeWindowPins(keys);
  if (!("ok" in result)) {
    if (result.refused === "full") postStatusLine({ text: BAR_FULL_LINE, kind: "info" });
    return false;
  }
  recordEmptied(keys);
  keep(keys);
  return true;
}

function keep(pins: string[]) {
  const { open } = usePinnedEdge.getState();
  usePinnedEdge.setState({ pins });
  // An unpinned key leaves the bar with it.
  if (open !== null && !pins.includes(open)) {
    closePinOverlay();
    usePinnedEdge.setState({ open: null });
  }
}

/** Opens or closes the docked bar: `rightPaneOpen`, saved, without the flag-off pane's notes
 *  load and navigation. */
export function setBarOpen(open: boolean) {
  useViewerStore.getState().setRightPaneOpen(open);
}

/** Shows `key` in the docked bar, opening it. */
export function showPin(key: string) {
  usePinnedEdge.setState({ open: key, lastUsed: key });
  setBarOpen(true);
}

/** Opens the folded bar over the tiles on `key`, remembering where focus goes back to: `from`,
 *  else what holds focus. Writes nothing the docked bar keeps. */
export function openPinOverlay(key: string, from?: HTMLElement) {
  const { overlay, returnFocus } = usePinnedEdge.getState();
  const active = from ?? document.activeElement;
  // Switching from one pin to another over the tiles keeps the focus to go back to.
  const back = overlay ? returnFocus : active instanceof HTMLElement ? active : null;
  usePinnedEdge.setState({ open: key, lastUsed: key, overlay: true, returnFocus: back });
}

/** Closes the overlay and puts focus back where it was; a click elsewhere passes
 *  `restoreFocus: false`, as focus is already where the person put it. */
export function closePinOverlay({ restoreFocus = true } = {}) {
  const { overlay, returnFocus } = usePinnedEdge.getState();
  if (!overlay) return;
  usePinnedEdge.setState({ overlay: false, returnFocus: null });
  if (restoreFocus && returnFocus?.isConnected) returnFocus.focus();
}

/** Posts why the bar is folded, replacing the line any earlier fold posted. */
function postBarFolded() {
  postStatusLine({ key: BAR_FOLD_KEY, text: BAR_FOLD_LINE, kind: "info" });
}

/** Follows the drawn fold: a fold says why; an unfold closes the overlay. */
export function setBarFolded(folded: boolean) {
  if (usePinnedEdge.getState().folded === folded) return;
  usePinnedEdge.setState({ folded });
  if (folded) postBarFolded();
  else closePinOverlay({ restoreFocus: false });
}

/** Whether the docked bar shows a pin now. */
function barShowing(): boolean {
  const { open, folded } = usePinnedEdge.getState();
  return open !== null && !folded && useViewerStore.getState().rightPaneOpen;
}

/** A pin's strip, clicked: the shown pin closes the bar, another shows in it. Folded, the strip
 *  opens and closes the overlay instead. */
export function pressPin(key: string, from?: HTMLElement) {
  const { open, folded, overlay } = usePinnedEdge.getState();
  if (folded) {
    if (overlay && open === key) closePinOverlay();
    else openPinOverlay(key, from);
  } else if (open === key && barShowing()) setBarOpen(false);
  else showPin(key);
}

/** The Move to ▸ "Pinned edge" row's text for `tileKey`, read before any click: what pinning
 *  does, with the bar full the hint that a pin has to go first, and the status line's hint once
 *  the pin lands. A pinned key is never full: pinning it again changes nothing. The tile menu
 *  reads it through the pin slot the bar registers. */
export function pinEdgeRow(
  tileKey: string,
  pins: readonly string[] = usePinnedEdge.getState().pins,
): { explanation: string; hint: string | null; full: boolean; pinned: string } {
  const full = !pins.includes(tileKey) && pins.length >= WINDOW_PINS_MAX;
  // Named as the tile menu names a tile, a workspace by its label.
  const name = tileNameOf(getActiveTeamKey(), tileKey);
  return {
    explanation: `Moves ${name} to the right edge, one click away`,
    hint: full ? BAR_FULL_LINE : null,
    full,
    pinned: `Pinned ${name} to the right edge`,
  };
}

/** Which of `keys` a team's tiles show, given the tree's tiles and the tabs its cells hold as
 *  `[cell, key]`: a key shows as a tile, or as a tab of a cell in the tree. The one placed rule,
 *  for the edge's render and for the keys. */
export function placedAmong(
  keys: readonly string[],
  leaves: ReadonlySet<string>,
  held: readonly (readonly [cell: string, key: string])[],
): string[] {
  return keys.filter(
    (key) => leaves.has(key) || held.some(([cell, tab]) => tab === key && leaves.has(cell)),
  );
}

/** ⌘J with the tiles flag on: closes the bar when it shows a pin, else shows the pin it showed
 *  last (the first pin before any is used), and in an empty bar pins the defaults again first. A pin that is also placed focuses its tile instead.
 *  Folded, it opens or closes the overlay and says why the bar is folded. */
export function openLastPinOverlay(from?: HTMLElement) {
  const { pins, open, lastUsed, folded, overlay } = usePinnedEdge.getState();
  if (folded && overlay) return closePinOverlay();
  if (!folded && barShowing()) return setBarOpen(false);
  const key = [open, lastUsed].find((k) => k !== null && pins.includes(k)) ?? pins[0];
  // An empty bar pins the defaults again and shows the first: the toggle is always a way back.
  if (key === undefined) return void restoreDefaultPins(from);
  const teamKey = getActiveTeamKey();
  if (isKeyInTiles(teamKey, key)) return openKeyInTiles(teamKey, key);
  if (!folded) return showPin(key);
  postBarFolded();
  openPinOverlay(key, from);
}

/** Pins the active org's defaults into an empty bar and shows the first. Two pins never fill the
 *  bar, so a refused write says so on the status line itself. */
async function restoreDefaultPins(from?: HTMLElement) {
  const org = useOrgStore.getState().activeOrgSlug;
  if (org === null || usePinnedEdge.getState().pins.length > 0) return;
  const kept = await replacePins(defaultPins(org)).catch(() => false);
  if (kept) openLastPinOverlay(from);
  else postStatusLine({ text: BAR_RESTORE_REFUSED_LINE, kind: "info" });
}

/** ⇧⌘I with the tiles flag on: the Inbox wherever it is. A placed Inbox is focused in its tile,
 *  a pinned one shows in the bar, and one in neither place (its count is in the title bar)
 *  opens in the tiles. Under the right slot it is always a tile. */
export function openInboxWherever(teamKey: string) {
  const { orgSlug } = parseTeamKey(teamKey);
  if (!orgSlug) return;
  const inbox = `inbox:${orgSlug}`;
  // Under the right slot there is no bar: the Inbox is focused where it is, else opens in the
  // right area, as Notes does.
  if (isRightSlot(useViewerStore.getState())) openInTilesOrRightArea(teamKey, inbox);
  else if (isKeyInTiles(teamKey, inbox)) openKeyInTiles(teamKey, inbox);
  else if (!usePinnedEdge.getState().pins.includes(inbox)) openKeyInTiles(teamKey, inbox);
  else if (usePinnedEdge.getState().folded) openPinOverlay(inbox);
  else showPin(inbox);
}

/** The Notes app's own key: the right edge's Notes pin, and the older tile that showed whichever
 *  note was active. A note opens as its own tab (`notes:<id>`, `noteTileKey`). */
export const NOTES_KEY = tileKeyOf({ kind: "notes" });

/** The tab the Notes button opens, focuses and closes: the note it would show, else the app's. */
export function notesButtonKey(): string {
  const id = noteToShow();
  return id === null ? NOTES_KEY : noteTileKey(id);
}

/** Where a rail button's tile is, for the right edge's Notes, Inbox and Foreman buttons: not open,
 *  open in a tile other than the focused one, or open in the focused tile. */
export type RailState = "closed" | "elsewhere" | "focused";
export type NotesState = RailState;

/**
 * With the right slot on, `key` where a tile can hold it: focused where it is open (the right
 * area is shown first when that is where it is), else opened in the right area, as a tab of its
 * focused tile. False, doing nothing, with the right slot off and `key` open nowhere.
 */
function openInTilesOrRightArea(teamKey: string, key: string): boolean {
  const held = scopeHoldingKeyId(teamKey, key);
  const right = useSlotAreas.getState().bindings[RIGHT_AREA];
  if (held !== null) {
    if (held === right) revealRightArea();
    openKeyInTiles(teamKey, key);
    return true;
  }
  if (!isRightSlot(useViewerStore.getState())) return false;
  // Bound to no workspace, the right area has no tiles to hold it: it opens in the team's.
  if (right !== undefined) revealRightArea();
  openKeyInTiles(right ?? teamKey, key);
  return true;
}

/**
 * The right edge's Notes button, and anything else that asks for Notes: the note it would show,
 * as its own tab, wherever it is. An open one is focused in its tile; one that is not open opens
 * in the right area. With the right slot off there is no right area, so Notes follows the Inbox's
 * rules: placed, pinned (the pin shows the Notes app) or neither. With no note yet, a new one
 * opens.
 */
export function openNotesWherever(teamKey: string) {
  const id = noteToShow();
  if (id !== null && openInTilesOrRightArea(teamKey, noteTileKey(id))) return;
  if (!usePinnedEdge.getState().pins.includes(NOTES_KEY)) void openNoteTile(teamKey);
  else if (usePinnedEdge.getState().folded) openPinOverlay(NOTES_KEY);
  else showPin(NOTES_KEY);
}

/** The right edge's Foreman button, and anything else that asks for the Foreman: its workspace
 *  focused where it is shown, else shown in the right area. */
export function openForemanWherever(): Promise<void> {
  return openForemanIn(isRightSlot(useViewerStore.getState()) ? RIGHT_AREA : undefined);
}

/** The right-edge Notes button's press: it opens Notes, focuses it where it is open elsewhere, and
 *  closes it while it is the focused tile. */
export function pressNotesButton(teamKey: string, state: NotesState) {
  if (state === "focused") closeKeyInTiles(teamKey, notesButtonKey());
  else openNotesWherever(teamKey);
}

/** Where a window records the pins for `org` that came back into the tiles under the right slot,
 *  beside the emptied marker: a JSON list of keys, so each comes back once. */
const returnedKey = (org: string) =>
  `codesense.pinned-edge.returned:${org}:${currentWindowLabel()}`;

function readReturned(org: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(returnedKey(org)) ?? "[]");
    return Array.isArray(saved) ? saved.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/** Where a window records that Notes came into the right area's tiles from the fixed panel, so it
 *  opens there once and a Notes the person closed stays closed. */
const notesTileKey = (org: string) =>
  `codesense.pinned-edge.notes-tile:${org}:${currentWindowLabel()}`;

/**
 * With the right slot on, the first launch after Notes became a tile: Notes opens in the right
 * area where the fixed panel was showing it. The panel was showing it when the right side was open
 * and the bar had not been emptied of Notes. It opens behind the area's focused tab, never taking
 * focus, once; a launch where the right area shows no workspace yet decides nothing and tries
 * again at the next. The pins themselves are read, never written.
 */
export async function migrateNotesToTile(org: string, teamKey: string): Promise<void> {
  if (localStorage.getItem(notesTileKey(org)) !== null) return;
  const keys = await readWindowPins().catch(() => null);
  if (keys === null) return;
  const showing = useViewerStore.getState().rightPaneOpen;
  const dropped = keys.length > 0 && !keys.includes(NOTES_KEY);
  if (showing && !dropped && !isKeyInTiles(teamKey, NOTES_KEY)) {
    const right = useSlotAreas.getState().bindings[RIGHT_AREA];
    if (right === undefined) return;
    openKeyInTiles(right, NOTES_KEY, { focus: false });
  }
  localStorage.setItem(notesTileKey(org), "1");
}

/** The status line for pins no tile had room for: they come back at the next launch. */
const returnFullLine = (names: readonly string[]) =>
  `No tile has room for ${names.join(", ")} from the right bar. Close a tab, and it comes back at the next launch.`;

/**
 * With the right slot on, brings this window's pins for `org` back into `teamKey`'s tiles, once
 * each: a pin that was a tile and is not placed anywhere is placed, all in one commit that is no
 * undo step, and each placed or already placed pin is recorded so it never comes back again. The
 * default seeds and a key that names no tile are skipped, and so is a ref from another org unless
 * it is already open. A pin no tile has room for is named on the status line and not recorded,
 * so the next launch tries again. The pins themselves are read, never written.
 */
export async function returnPinnedTiles(org: string, teamKey: string): Promise<void> {
  const keys = await readWindowPins().catch(() => null);
  if (!keys) return;
  const returned = readReturned(org);
  const seeds = defaultPins(org);
  const due = keys.filter(
    (key) => !returned.includes(key) && !seeds.includes(key) && tileKindOf(key) !== null,
  );
  const own = due.filter((key) => (orgOfTileKey(key) ?? org) === org);
  const result = placeKeysInTiles(teamKey, own);
  if (!result) return;
  // The record follows the layout's commit, so a pin is never marked returned before it is saved;
  // a launch cut short in between finds the pin placed and records it then.
  if (result.placed.length > 0) await flushGroupCommits();
  const open = due.filter((key) => !own.includes(key) && isKeyInTiles(teamKey, key));
  const done = [...result.placed, ...result.held, ...open];
  if (done.length > 0)
    localStorage.setItem(returnedKey(org), JSON.stringify([...returned, ...done]));
  if (result.full.length > 0)
    postStatusLine({
      text: returnFullLine(result.full.map((key) => tileNameOf(teamKey, key))),
      kind: "info",
    });
}
