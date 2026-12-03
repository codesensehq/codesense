// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";

import {
  selectForegroundTileRoot,
  selectSessionHome,
  selectTiledTerminalTabs,
  selectWorkspaceTabs,
  useViewerStore,
  type TerminalTab,
  type ViewerState,
} from "@/shared/stores/viewer-store";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { closeWorkspaceTile } from "../lib/tile-key-actions";

/** A tab whose process ended cleanly: code 0, no signal. It has nothing left to show, unlike a
 *  failure, whose ended bar stays until the person closes it. */
const exitedClean = (tab: TerminalTab): boolean =>
  tab.exit !== undefined && tab.exit.code === 0 && !tab.exit.signal;

/** Each drawn workspace tile's live tabs' sessions (running, or ended other than cleanly), by
 *  leaf id; none with tiles off or before the terminal hosts answered. */
function liveSessions(s: ViewerState, teamKey: string): Map<string, Set<string>> {
  const live = new Map<string, Set<string>>();
  if (s.terminalLayout.tiles !== true || !s.terminalLayout.hydrated) return live;
  const open = new Set((s.workspaces[teamKey] ?? []).map((w) => w.id));
  for (const id of leafWorkspaceIds(selectForegroundTileRoot(s, teamKey))) {
    if (!open.has(id)) continue;
    const tabs = selectWorkspaceTabs(s, teamKey, id).filter((t) => !exitedClean(t));
    live.set(id, new Set(tabs.map((t) => t.sessionId)));
  }
  return live;
}

/** Whether `session`, live in `leaf`'s tile before, has ended: gone from every host (killed by the
 *  tab's ×, an agent's `close_terminal_tab`, an ended tab's Close), or still in that workspace,
 *  exited cleanly. One moved to another workspace, adopted, torn off to another window or moved
 *  into a tile of its own is still running somewhere: not an end. */
function ended(s: ViewerState, teamKey: string, leaf: string, session: string): boolean {
  const home = selectSessionHome(s, session);
  if (!home) return true;
  return home.teamKey === teamKey && home.workspaceId === leaf && exitedClean(home.tab);
}

/** The terminal hosts' lifetimes: a host that came back (a restart, a re-admission) is a new
 *  one, whose tabs are not the old ones ended. This assumes a host that drops out changes
 *  `members` in the same layout update that drops its tabs, so that update closes nothing. */
function hostLifetimes(s: ViewerState): string {
  return Object.entries(s.terminalLayout.members)
    .map(([key, m]) => `${key}:${m.target.admissionRevision}:${m.target.namespace.epoch}`)
    .sort()
    .join("\n");
}

/** Whether the person is in `leaf`'s tile: keyboard focus in its body or frame. Focus anywhere
 *  else on the page (the Inbox composer, a doc) is the person at work there, so the close moves
 *  no focus. Only with nothing focused does the tile focus store's cell, else the team's active
 *  workspace, say where the person is. */
function holdsFocus(s: ViewerState, teamKey: string, leaf: string): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  if (active && active !== document.body) {
    const body = active.closest<HTMLElement>("[data-tile-body]")?.dataset.tileBody;
    const frame = active.closest<HTMLElement>("[data-tile-frame]")?.dataset.tileFrame;
    return body === leaf || frame === leaf;
  }
  const focused = focusOfTeam(useTileFocus.getState().byTeam, teamKey).focused;
  return focused ? focused === leaf : s.activeWorkspace[teamKey] === leaf;
}

interface Seen {
  teamKey: string;
  hosts: string;
  live: Map<string, Set<string>>;
}

/**
 * With tiles on, a workspace tile whose last live tab ended closes, as a tile of tabs does when
 * its last tab leaves (`closeWorkspaceTile`): the tab's ×, an agent's `close_terminal_tab` and an
 * ended tab's Close all end in the host dropping the tab, and a process that exits cleanly has
 * ended too, so the one rule here, run on every change to the tab lists, covers them all. A tab
 * that moved (to another workspace, an adoption, a tear-off, a tile of its own) has not ended,
 * and a workspace with agents in tiles of their own keeps its tile. The only tile on screen stays:
 * a whole empty workspace shows its own empty state, a tile never does. A workspace opened with
 * no terminal yet (a story before its lead starts) is not one whose tab ended, and stays. Focus,
 * when it was in the closing tile, goes to the tile beside it.
 */
export function useEmptyWorkspaceTileClose(teamKey: string | null): void {
  // What the rule reads: the tab lists (`byKey`) first; `tiles` and `hydrated` gate it, and
  // `members` tells a host that came back from one whose tabs ended.
  const byKey = useViewerStore((s) => s.terminalLayout.byKey);
  const tiles = useViewerStore((s) => s.terminalLayout.tiles);
  const hydrated = useViewerStore((s) => s.terminalLayout.hydrated);
  const members = useViewerStore((s) => s.terminalLayout.members);
  const seen = useRef<Seen | null>(null);
  useEffect(() => {
    if (!teamKey) {
      seen.current = null;
      return;
    }
    const s = useViewerStore.getState();
    const hosts = hostLifetimes(s);
    const live = liveSessions(s, teamKey);
    const prev = seen.current;
    const same = prev !== null && prev.teamKey === teamKey && prev.hosts === hosts;
    const emptied = same
      ? [...live]
          .filter(([leaf, now]) => now.size === 0 && (prev.live.get(leaf)?.size ?? 0) > 0)
          .filter(([leaf]) => selectTiledTerminalTabs(s, teamKey, leaf).length === 0)
          .filter(([leaf]) => [...prev.live.get(leaf)!].every((id) => ended(s, teamKey, leaf, id)))
          .map(([leaf]) => leaf)
      : [];
    for (const leaf of emptied) {
      const focus = holdsFocus(useViewerStore.getState(), teamKey, leaf);
      closeWorkspaceTile(teamKey, leaf, { focus });
    }
    seen.current = {
      teamKey,
      hosts,
      live: emptied.length > 0 ? liveSessions(useViewerStore.getState(), teamKey) : live,
    };
  }, [teamKey, byKey, tiles, hydrated, members]);
}
