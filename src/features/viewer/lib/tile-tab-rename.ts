// SPDX-License-Identifier: MIT
/**
 * Rename on a tile's tab, with the tiles flag on: a shell's or an agent's tab edits its name in
 * place (F2 on its focused tab, a double-click on its name, or its menu's Rename…). The tile tab
 * bar showing it takes the request (`requestTabRename`, the one a workspace's strip takes).
 *
 * A rename changes the tab's label only, written as a rename on a strip writes it
 * (`renameTerminalTab`): a shell's label is its terminal tab's name, an agent's the name chosen
 * for its session, and the agent keeps its own name in the tab's tooltip and in the lists. It is
 * no layout change and records nothing. A file tab's label and an agent's name everywhere are not
 * renamed here.
 */
import type { SessionListRow } from "@/tauri/commands";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useViewerStore, type ViewerState } from "@/shared/stores/viewer-store";
import { tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { runningSessionOfAgentKey } from "./session-of-agent-key";
import { requestTabRename } from "./terminal-tab-keys";
import { tileKeysOn } from "./tile-key-actions";

/** Whether a tile tab of `key` renames: a shell's or an agent's. */
export function canRenameTileTab(key: string): boolean {
  const kind = tileKindOf(key);
  return kind === "shell" || kind === "agent";
}

/** The session a shell or agent tab runs, and the team its label is kept under. */
function sessionOf(
  key: string,
  rows: readonly SessionListRow[] | null,
): { session: string; teamKey: string | null } | null {
  const ref = tileRefOfKey(key);
  if (ref?.kind === "shell") return { session: ref.tabId, teamKey: null };
  if (ref?.kind !== "agent") return null;
  const session = runningSessionOfAgentKey(key, rows);
  return session ? { session, teamKey: buildTeamKey(ref.org, ref.team) } : null;
}

/** The name of the terminal tab running `session`, wherever its workspace holds it. */
function terminalTabName(s: ViewerState, session: string): string | null {
  for (const layout of Object.values(s.terminalLayout.byKey)) {
    for (const tabs of [layout.tiledTabs, layout.tabs, layout.hiddenTabs]) {
      const tab = tabs?.find((t) => t.sessionId === session);
      if (tab) return tab.name;
    }
  }
  return null;
}

/**
 * A tile tab's label, or null to show its face's name: a shell's terminal tab name, an agent's
 * name chosen for its running session once renamed. Null for any other kind.
 */
export function tileTabLabelOf(
  s: ViewerState,
  key: string,
  rows: readonly SessionListRow[] | null,
): string | null {
  const found = sessionOf(key, rows);
  if (!found) return null;
  if (found.teamKey === null) return terminalTabName(s, found.session);
  return s.agentIdentity[found.teamKey]?.[found.session]?.name ?? null;
}

/**
 * Renames the tile tab `key` of `teamKey`'s tiles to `name`, its label only. False, renaming
 * nothing, for a tab that is not a shell's or a running agent's.
 */
export function renameTileTab(
  teamKey: string,
  key: string,
  name: string,
  rows: readonly SessionListRow[] | null,
): boolean {
  const found = sessionOf(key, rows);
  if (!found) return false;
  useViewerStore.getState().renameTerminalTab(found.teamKey ?? teamKey, found.session, name);
  return true;
}

/**
 * F2 with tiles on: the shell or agent tab whose tab holds keyboard focus edits its name in place.
 * False with the flag off, or focus on no such tab, so today's rename runs.
 */
export function renameFocusedTileTab(): boolean {
  if (!tileKeysOn() || typeof document === "undefined") return false;
  const pill = document.activeElement?.closest<HTMLElement>("[data-tile-tab]");
  const key = pill?.dataset.tileTab;
  if (!key || !canRenameTileTab(key)) return false;
  requestTabRename(key);
  return true;
}
