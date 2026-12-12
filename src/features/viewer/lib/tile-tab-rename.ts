// SPDX-License-Identifier: MIT
/**
 * Rename on a tile's tab, with the tiles flag on: a shell's or an agent's tab edits its name in
 * place (F2 on its focused tab, a double-click on its name, or its menu's Rename…). The tile tab
 * bar showing it takes the request (`requestTabRename`, the one a workspace's strip takes).
 *
 * A rename changes the tab's label only, written as a rename on a strip writes it
 * (`renameTerminalTab`): a shell's label is its terminal tab's name, an agent's the name chosen
 * for its session, and the agent keeps its own name in the tab's tooltip and in the lists. It is
 * no layout change and records nothing. An agent's name everywhere is not renamed here. A file's
 * tab edits the same way, but a name typed there renames the file (`renameFileTile`).
 */
import type { SessionListRow } from "@/tauri/commands";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useViewerStore, type ViewerState } from "@/shared/stores/viewer-store";
import { tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";

import { handleOfAgentKey, runningSessionOfAgentKey } from "./session-of-agent-key";
import { requestTabRename } from "./terminal-tab-keys";
import { terminalTabNames } from "./tab-names-by-session";
import { tileKeysOn } from "./tile-key-actions";

/** Whether a tile tab of `key` renames: a shell's or an agent's. */
export function canRenameTileTab(key: string): boolean {
  const kind = tileKindOf(key);
  return kind === "shell" || kind === "agent";
}

/** Whether the tab `key` is a file's, which renames the file itself (not a label): the tab bar's
 *  double-click and its ⋯'s Rename… open the edit, and a name typed there renames the file. */
export function canRenameFileTab(key: string): boolean {
  const kind = tileKindOf(key);
  return kind === "file" || kind === "path";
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

/** The label of the tab `key` running `session`: a shell's terminal tab name, an agent's name
 *  chosen for its session once renamed, else the name its session is listed under
 *  (`displayName`), never its key's raw handle. */
function labelOf(
  s: ViewerState,
  key: string,
  session: string | null,
  displayName: string | null,
): string | null {
  const ref = tileRefOfKey(key);
  // An agent whose session isn't running still goes by the name it is listed under.
  if (!session) return ref?.kind === "agent" ? displayName : null;
  if (ref?.kind === "shell") return terminalTabNames(s).get(session) ?? null;
  if (ref?.kind !== "agent") return null;
  return s.agentIdentity[buildTeamKey(ref.org, ref.team)]?.[session]?.name ?? displayName;
}

/** The session each of `keys` runs, in order, null for none: all a tab's label reads of the
 *  session list, so a list change for other sessions changes nothing here. */
export function tileTabSessionsOf(
  keys: readonly string[],
  rows: readonly SessionListRow[] | null,
): (string | null)[] {
  return keys.map((key) => sessionOf(key, rows)?.session ?? null);
}

/** The name each agent tab of `keys` runs its session under in the list (`displayName`), in
 *  order, null for any other tab or none. */
export function tileTabDisplayNamesOf(
  keys: readonly string[],
  rows: readonly SessionListRow[] | null,
): (string | null)[] {
  return keys.map((key) => {
    if (tileRefOfKey(key)?.kind !== "agent") return null;
    // Its running session's row, else the row its handle names, running or not.
    const session = sessionOf(key, rows)?.session;
    const handle = handleOfAgentKey(key);
    const row =
      (session && rows?.find((r) => r.sessionId === session)) ||
      (handle && rows?.find((r) => r.handle === handle));
    return row ? row.displayName || null : null;
  });
}

/** The labels of `keys` running `sessions` (`tileTabSessionsOf`), by key, for those that have
 *  one; `names` (`tileTabDisplayNamesOf`) name an agent tab not renamed. */
export function tileTabLabelsOf(
  s: ViewerState,
  keys: readonly string[],
  sessions: readonly (string | null)[],
  names: readonly (string | null)[],
): Record<string, string> {
  const out: Record<string, string> = {};
  keys.forEach((key, i) => {
    const label = labelOf(s, key, sessions[i] ?? null, names[i] ?? null);
    if (label) out[key] = label;
  });
  return out;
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
 * F2 with tiles on: the shell, agent or file tab whose tab holds keyboard focus edits its name in
 * place. False with the flag off, or focus on no such tab, so today's rename runs.
 */
export function renameFocusedTileTab(): boolean {
  if (!tileKeysOn() || typeof document === "undefined") return false;
  const pill = document.activeElement?.closest<HTMLElement>("[data-tile-tab]");
  const key = pill?.dataset.tileTab;
  if (!key || !(canRenameTileTab(key) || canRenameFileTab(key))) return false;
  requestTabRename(key);
  return true;
}
