// SPDX-License-Identifier: MIT
/**
 * The name of a terminal tab by its session, wherever its workspace holds it. A tile tab, a nav
 * row or a status line that names a shell reads it here, so a terminal opened with a name (from
 * the + menu, a rename, or MCP `open_terminal_tab name`) shows that name, and a shell tab whose
 * terminal is not known shows `TERMINAL_FALLBACK_NAME`, never its session id.
 */
import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import { heldCellTabKeys, useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore, type ViewerState } from "@/shared/stores/viewer-store";

/** What a terminal's tab is called when no layout lists its tab (yet, or any more). */
export const TERMINAL_FALLBACK_NAME = "Terminal";

/** Each terminal tab's name by its session, kept per terminal layout so every tab bar reads one
 *  index between layout changes. */
const namesByLayout = new WeakMap<ViewerState["terminalLayout"]["byKey"], Map<string, string>>();

/** What a shell was when a layout last listed it: kept after its tab is gone, so a Restart on a
 *  gone shell starts the same name in the same folder and workspace. */
export interface RememberedShell {
  name: string;
  /** Its own folder, else its workspace's; unset when neither is known. */
  cwd?: string;
  workspaceId?: string;
}

/** Shells the layouts list now, or listed before while a tile still holds their tab. */
const remembered = new Map<string, RememberedShell>();

/** What `session` was the last time a layout listed its tab, or undefined (never listed in this
 *  run, as after a restart of the app, or its tab has left every tile). */
export function rememberedShellOf(session: string): RememberedShell | undefined {
  terminalTabNames(useViewerStore.getState());
  return remembered.get(session);
}

/** Every shell the layouts of `s` list, as a Restart would start it again. */
function listedShells(s: ViewerState): Map<string, RememberedShell> {
  const listed = new Map<string, RememberedShell>();
  for (const [layoutKey, layout] of Object.entries(s.terminalLayout?.byKey ?? {})) {
    const team = parseWorkspaceKey(layoutKey)?.teamKey ?? "";
    const workspace = s.workspaces?.[team]?.find((w) => workspaceKey(team, w) === layoutKey);
    for (const tabs of [layout.tiledTabs, layout.tabs, layout.hiddenTabs])
      for (const tab of tabs ?? []) {
        if (listed.has(tab.sessionId)) continue;
        listed.set(tab.sessionId, {
          name: tab.name,
          cwd: tab.cwd || workspace?.cwd || undefined,
          workspaceId: workspace?.id,
        });
      }
  }
  return listed;
}

/** Records the shells the layouts list, and forgets one that no layout lists and no tile holds
 *  as a tab: nothing can Restart it any more. */
function rememberShells(s: ViewerState): void {
  const listed = listedShells(s);
  for (const [session, shell] of listed) remembered.set(session, shell);
  if (remembered.size === listed.size) return;
  const held = new Set<string>();
  for (const cells of Object.values(useTileCellTabs.getState().byTeam))
    for (const key of heldCellTabKeys(cells)) held.add(key);
  for (const session of remembered.keys())
    if (!listed.has(session) && !held.has(session)) remembered.delete(session);
}

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** Each terminal tab's name by its session. Cached per layout: the shells are recorded, and
 *  forgotten ones pruned, once per layout change, never on a cached read. */
export function terminalTabNames(s: ViewerState): ReadonlyMap<string, string> {
  const byKey = s.terminalLayout?.byKey;
  if (!byKey) return NO_NAMES;
  let names = namesByLayout.get(byKey);
  if (names) return names;
  names = new Map();
  for (const layout of Object.values(byKey))
    for (const tabs of [layout.tiledTabs, layout.tabs, layout.hiddenTabs])
      for (const tab of tabs ?? [])
        if (!names.has(tab.sessionId)) names.set(tab.sessionId, tab.name);
  namesByLayout.set(byKey, names);
  rememberShells(s);
  return names;
}

/** The name of the terminal tab running `session`, or null when no layout lists it. */
export function terminalTabNameOf(session: string): string | null {
  return terminalTabNames(useViewerStore.getState()).get(session)?.trim() || null;
}
