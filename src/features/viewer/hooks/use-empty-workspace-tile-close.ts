// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef } from "react";

import { currentWindowLabel, MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";
import { satelliteTileIds } from "@/shared/windows/owner-map";

import { foldClosedTab } from "../lib/closed-tab-history";
import {
  closeAskedAt,
  getViewerState,
  selectScopeTileRoot,
  selectSessionHome,
  selectTiledTerminalTabs,
  selectWorkspaceTabs,
  subscribeViewerState,
  type TerminalTab,
  type ViewerState,
} from "../lib/cli-workspace/store/viewer-access";
import { endEndedTab } from "../lib/terminal-close";
import { setTileClosing } from "../lib/tile-closing";
import { canCloseWorkspaceTile, closeWorkspaceTile } from "../lib/tile-key-actions";

/**
 * How long a tab gone from every host layout, with no close this viewer asked for, is waited on
 * before it counts as ended. A host announces a move as two layouts, the workspace it left and
 * then the one it joined (`place` in the host's layout publishes both, one event each), and the
 * app applies each event on its own; a tab seen in neither between the two is moving, not ended.
 * The rule weighs the wait again when the second lands, so it only covers that gap.
 *
 * Measured from the code path: the host builds both events in one batch and emits them in one
 * synchronous loop, the app's reader forwards each frame as it reads it, and the window applies
 * each event synchronously. Nothing waits between the two, so they arrive back to back, a few
 * milliseconds apart at most; the margin covers a long task on the window's main thread.
 */
export const END_SETTLE_MS = 100;

/** A tab whose process ended cleanly: code 0, no signal. It has nothing left to show, unlike a
 *  failure, whose ended bar stays until the person closes it. */
const exitedClean = (tab: TerminalTab): boolean =>
  tab.exit !== undefined && tab.exit.code === 0 && !tab.exit.signal;

/** The host lifetime that holds each session: its member and that member's admission and
 *  namespace epoch. A host that went away or came back (a restart, a re-admission) is another
 *  lifetime, and a tab it no longer lists has not ended. An entry this viewer dismissed (an
 *  ended tab it closed) is not held. */
function hostLifetimes(s: ViewerState): Map<string, string> {
  const held = new Map<string, string>();
  for (const [key, member] of Object.entries(s.terminalLayout.members)) {
    // A Machine that stopped answering shows its last layout, frozen: nothing in it ends.
    const life = `${key}\n${member.target.admissionRevision}\n${member.target.namespace.epoch}`;
    const dismissed = new Set(member.dismissed);
    for (const layout of Object.values(member.workspaces)) {
      for (const entry of layout.tabs) {
        if (!dismissed.has(entry.session)) held.set(entry.session, life);
      }
    }
  }
  return held;
}

/** Whether the host lifetime `life` still serves. */
function lifeServes(s: ViewerState, life: string): boolean {
  const [key, admission, epoch] = life.split("\n");
  const member = s.terminalLayout.members[key];
  return (
    !!member &&
    member.offlineSince === undefined &&
    member.target.admissionRevision === admission &&
    member.target.namespace.epoch === epoch
  );
}

/** The window that closes the workspace tile `leaf`: the satellite the owner map gives it, else
 *  `main`. One window, so a leaf two windows draw closes once. */
function ownerOfLeaf(leaf: string): string {
  for (const [label, ids] of satelliteTileIds()) if (ids.has(leaf)) return label;
  return MAIN_WINDOW_LABEL;
}

/** One live tab of a tile, the host lifetime it was last seen in, and since when the rule has
 *  seen it live (a close asked before then was not its end). */
interface Seen {
  tab: TerminalTab;
  life: string | undefined;
  since: number;
}

/** A team's tiles as the rule last read them. */
interface TeamSeen {
  /** Each drawn workspace tile's live tabs (running, or ended other than cleanly), its agents
   *  in tiles of their own included, by session, by leaf. */
  live: Map<string, Map<string, Seen>>;
  /** The sessions of the drawn tiles' strip tabs still running. */
  running: Set<string>;
}

/** The workspace tiles this window draws and closes for `teamKey`: open workspaces only, in the
 *  team's foreground scope. A workspace a slot area shows is the one workspace of its own tree,
 *  which the rule never closes: it leaves its area instead. */
function ownLeaves(s: ViewerState, teamKey: string): string[] {
  const open = new Set((s.workspaces[teamKey] ?? []).map((w) => w.id));
  const here = currentWindowLabel();
  return leafWorkspaceIds(selectScopeTileRoot(s, teamKey)).filter(
    (id) => open.has(id) && ownerOfLeaf(id) === here,
  );
}

function read(
  s: ViewerState,
  teamKey: string,
  held: Map<string, string>,
  prev: TeamSeen | undefined,
): TeamSeen {
  const at = Date.now();
  const sinceOf = (leaf: string, session: string) =>
    prev?.live.get(leaf)?.get(session)?.since ?? at;
  const live = new Map<string, Map<string, Seen>>();
  const running = new Set<string>();
  for (const leaf of ownLeaves(s, teamKey)) {
    const tabs = selectWorkspaceTabs(s, teamKey, leaf);
    for (const tab of tabs) if (!tab.exit) running.add(tab.sessionId);
    const kept = [...tabs, ...selectTiledTerminalTabs(s, teamKey, leaf)].filter(
      (t) => !exitedClean(t),
    );
    live.set(
      leaf,
      new Map(
        kept.map((tab) => [
          tab.sessionId,
          { tab, life: held.get(tab.sessionId), since: sinceOf(leaf, tab.sessionId) },
        ]),
      ),
    );
  }
  return { live, running };
}

/** What became of a tab no longer live in its tile. */
type Fate = "ended" | "gone" | "stayed";

/**
 * `ended`: its host dropped it after a close this viewer asked for (the tab's ×, an ended tab's
 * Close), or it is still in that workspace, exited cleanly. `gone`: its host, still serving,
 * lists it nowhere and nobody here closed it (an agent's `close_terminal_tab`, or a move between
 * its two layouts): an end once it stays gone past the settle window. `stayed`: anything else, a
 * tab running elsewhere (moved, adopted, torn off) or whose host went away or came back.
 */
function fateOf(
  s: ViewerState,
  held: Map<string, string>,
  teamKey: string,
  leaf: string,
  session: string,
  seen: Seen,
): Fate {
  if (held.has(session)) {
    const home = selectSessionHome(s, session);
    const here = home?.teamKey === teamKey && home.workspaceId === leaf;
    return here && exitedClean(home.tab) ? "ended" : "stayed";
  }
  if (seen.life === undefined || !lifeServes(s, seen.life)) return "stayed";
  const asked = closeAskedAt(session);
  return asked !== undefined && asked >= seen.since ? "ended" : "gone";
}

/**
 * Whether the person is in `leaf`'s tile, read from the document of the window that closes it:
 * keyboard focus in its body or frame. A window without focus has nobody in it (the person
 * works in another window). Focus anywhere else in it (the Inbox composer, a doc) is the person
 * at work there, so the close moves no focus. Only with nothing focused does the tile focus
 * store's cell, else the team's active workspace, say where the person is.
 */
export function holdsFocus(
  s: ViewerState,
  teamKey: string,
  leaf: string,
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): boolean {
  if (!doc || !doc.hasFocus()) return false;
  const active = doc.activeElement;
  if (active && active !== doc.body) {
    const body = active.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
    const frame = active.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame;
    return body === leaf || frame === leaf;
  }
  const focused = focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused;
  return focused ? focused === leaf : s.activeWorkspace[teamKey] === leaf;
}

const tileKey = (teamKey: string, leaf: string) => `${teamKey}\n${leaf}`;

/** The rule's state in one window: what each team's tiles held, and the closes waiting out the
 *  settle window. Kept across team switches, so a tile whose last tab ended while its team was
 *  not shown closes when it shows again. */
interface RuleState {
  seen: Map<string, TeamSeen>;
  pending: Map<string, Pending>;
}

/** A close waiting out the settle window: the tile's live tabs before its last went, and its
 *  tabs that exited cleanly meanwhile, which the tile's close keeps and anything else closes. */
interface Pending {
  teamKey: string;
  leaf: string;
  before: Map<string, Seen>;
  exits: TerminalTab[];
  timer: ReturnType<typeof setTimeout>;
}

/** Closes `leaf`'s tile. A tile whose last tab was ended (not exited cleanly, which it keeps for
 *  its reopen) folds that tab into its close, so its reopen brings back a fresh shell. */
function closeLeaf(
  teamKey: string,
  leaf: string,
  last: TerminalTab | undefined,
  doc: Document | undefined,
): boolean {
  const s = getViewerState();
  const focus = holdsFocus(s, teamKey, leaf, doc);
  const keeps = selectWorkspaceTabs(s, teamKey, leaf).some(exitedClean);
  if (!closeWorkspaceTile(teamKey, leaf, { focus })) return false;
  if (!keeps && last) foldClosedTab(teamKey, leaf, last);
  return true;
}

/** Drops the close waiting on `key`, closing the tabs that exited cleanly while it waited. With
 *  `keep`, the tabs it waited on stay what the rule last saw in that tile, so the close is weighed
 *  again when the rule next runs for its team (the team shown again after a switch), and the tabs
 *  that exited meanwhile count as running, so that pass finds their exits again. */
function cancel(state: RuleState, key: string, { keep = false } = {}): void {
  const pending = state.pending.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  state.pending.delete(key);
  setTileClosing(pending.teamKey, pending.leaf, false);
  const seen = keep ? state.seen.get(pending.teamKey) : undefined;
  if (seen) {
    seen.live.set(pending.leaf, pending.before);
    for (const tab of pending.exits) seen.running.add(tab.sessionId);
    return;
  }
  for (const tab of pending.exits) endEndedTab(pending.teamKey, pending.leaf, tab.id);
}

/** One pass of the rule over `teamKey`'s tiles; see {@link useEmptyWorkspaceTileClose}. */
function check(state: RuleState, teamKey: string, doc: Document | undefined): void {
  const s = getViewerState();
  if (s.terminalLayout.tiles !== true || !s.terminalLayout.hydrated) {
    // Nothing read until the hosts answered: what shows then is no tab's end.
    state.seen.delete(teamKey);
    return;
  }
  const held = hostLifetimes(s);
  const prev = state.seen.get(teamKey);
  const now = read(s, teamKey, held, prev);
  state.seen.set(teamKey, now);
  if (!prev) return;
  // A clean exit closes its tab as its Close does (⇧⌘T reopens it), unless it was its tile's
  // last live tab: the tile's close keeps it then, for its reopen.
  const exits: { leaf: string; tab: TerminalTab }[] = [];
  for (const leaf of now.live.keys()) {
    for (const tab of selectWorkspaceTabs(s, teamKey, leaf)) {
      if (exitedClean(tab) && prev.running.has(tab.sessionId)) exits.push({ leaf, tab });
    }
  }
  // A close waiting out its window is weighed again: a tab back in the tile, or one that turns up
  // elsewhere (a move's second layout), cancels it at once.
  for (const [key, pending] of [...state.pending]) {
    if (pending.teamKey !== teamKey) continue;
    const back = (now.live.get(pending.leaf)?.size ?? 0) > 0;
    const stayed = [...pending.before].some(
      ([session, seen]) => fateOf(s, held, teamKey, pending.leaf, session, seen) === "stayed",
    );
    if (back || stayed) cancel(state, key);
  }
  const closed = new Set<string>();
  for (const [leaf, live] of now.live) {
    const key = tileKey(teamKey, leaf);
    if (live.size > 0) {
      cancel(state, key);
      continue;
    }
    // The Foreman workspace stays open with no tab left, on its own empty state.
    if (isForemanWorkspaceId(leaf)) continue;
    const before = prev.live.get(leaf);
    if (!before || before.size === 0 || state.pending.has(key)) continue;
    const fates = [...before].map(([session, seen]) =>
      fateOf(s, held, teamKey, leaf, session, seen),
    );
    if (fates.includes("stayed")) continue;
    const last = [...before.values()].at(-1)?.tab;
    if (fates.every((fate) => fate === "ended")) {
      if (closeLeaf(teamKey, leaf, last, doc)) closed.add(leaf);
      continue;
    }
    // A tile that cannot close (the only one, or beside only docs) is never marked closing: it
    // stays, on its empty body.
    if (!canCloseWorkspaceTile(teamKey, leaf)) continue;
    // Gone with no close asked here: an end only once it stays gone past the settle window.
    setTileClosing(teamKey, leaf, true);
    const timer = setTimeout(() => {
      const exited = state.pending.get(key)?.exits ?? [];
      state.pending.delete(key);
      setTileClosing(teamKey, leaf, false);
      const at = getViewerState();
      const heldNow = hostLifetimes(at);
      const still = ownLeaves(at, teamKey).includes(leaf);
      const empty = read(at, teamKey, heldNow, undefined).live.get(leaf)?.size === 0;
      const ended = [...before].every(
        ([session, seen]) => fateOf(at, heldNow, teamKey, leaf, session, seen) !== "stayed",
      );
      const closes = still && empty && ended && closeLeaf(teamKey, leaf, last, doc);
      if (!closes) for (const tab of exited) endEndedTab(teamKey, leaf, tab.id);
      check(state, teamKey, doc);
    }, END_SETTLE_MS);
    state.pending.set(key, { teamKey, leaf, before, exits: [], timer });
  }
  for (const { leaf, tab } of exits) {
    // Kept by its tile's close, or held by one about to happen until it does or doesn't. A tile
    // that stays (the only one, or beside only docs) shows its empty body once its last tab
    // closed itself.
    if (closed.has(leaf)) continue;
    const pending = state.pending.get(tileKey(teamKey, leaf));
    if (pending) pending.exits.push(tab);
    else endEndedTab(teamKey, leaf, tab.id);
  }
  if (closed.size > 0 || exits.length > 0) {
    const after = getViewerState();
    state.seen.set(teamKey, read(after, teamKey, hostLifetimes(after), now));
  }
}

/**
 * With tiles on, a workspace tile whose last live tab ended closes, as a tile of tabs does when
 * its last tab leaves (`closeWorkspaceTile`): the tab's ×, an agent's `close_terminal_tab` and an
 * ended tab's Close all end in the host dropping the tab, and a process that exits cleanly has
 * ended too, so the one rule here, run on every change to the store before anything draws it,
 * covers them all. A tab that moved (to another workspace, an adoption, a tear-off, a tile of its
 * own) has not ended, nor has one whose host went away or came back. A workspace whose agent runs
 * in a tile of its own keeps its tile while that agent runs. The only tile on screen stays: a
 * whole empty workspace shows its own empty state, a tile never does. A workspace opened with no
 * terminal yet (a story before its lead starts) is not one whose tab ended, and stays, and so
 * does the Foreman workspace, which never closes. Focus,
 * when the person was in the closing tile, goes to the tile beside it.
 *
 * Each window that draws workspace tiles mounts it, and each closes only the tiles the owner map
 * gives it (`main` the tiles no satellite holds), reading focus from its own `doc`.
 */
export function useEmptyWorkspaceTileClose(
  teamKey: string | null,
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): void {
  const state = useRef<RuleState>({ seen: new Map(), pending: new Map() });
  // Set when the rule unmounts (tiles turned off), before the effect below cleans up:
  // its state goes with it, so a close then finishes the exits it held instead of carrying them.
  const unmounting = useRef(false);
  useLayoutEffect(() => {
    unmounting.current = false;
    return () => {
      unmounting.current = true;
    };
  }, []);
  // Before paint: the store's own change runs the rule, so a closing tile never draws empty.
  useLayoutEffect(() => {
    if (!teamKey) return;
    const rule = state.current;
    let running = false;
    let again = false;
    let last: { layout: unknown; tree: unknown; workspaces: unknown } | null = null;
    const run = () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          check(rule, teamKey, doc);
        } while (again);
      } finally {
        running = false;
      }
    };
    run();
    const off = subscribeViewerState((s) => {
      // Only a change to what the rule reads: the tab lists, the trees, the open workspaces.
      const next = {
        layout: s.terminalLayout,
        tree: selectScopeTileRoot(s, teamKey),
        workspaces: s.workspaces,
      };
      if (
        last &&
        last.layout === next.layout &&
        last.tree === next.tree &&
        last.workspaces === next.workspaces
      ) {
        return;
      }
      last = next;
      run();
    });
    return () => {
      off();
      const keep = !unmounting.current;
      for (const key of [...rule.pending.keys()]) {
        if (rule.pending.get(key)?.teamKey === teamKey) cancel(rule, key, { keep });
      }
    };
  }, [teamKey, doc]);
}
