// SPDX-License-Identifier: MIT
/**
 * The name of a terminal tab by its session, wherever its workspace holds it. A tile tab, a nav
 * row or a status line that names a shell reads it here, so a terminal opened with a name (from
 * the + menu, a rename, or MCP `open_terminal_tab name`) shows that name, and a shell tab whose
 * terminal is not known shows `TERMINAL_FALLBACK_NAME`, never its session id.
 */
import { useViewerStore, type ViewerState } from "@/shared/stores/viewer-store";

/** What a terminal's tab is called when no layout lists its tab (yet, or any more). */
export const TERMINAL_FALLBACK_NAME = "Terminal";

/** Each terminal tab's name by its session, kept per terminal layout so every tab bar reads one
 *  index between layout changes. */
const namesByLayout = new WeakMap<ViewerState["terminalLayout"]["byKey"], Map<string, string>>();

const NO_NAMES: ReadonlyMap<string, string> = new Map();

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
  return names;
}

/** The name of the terminal tab running `session`, or null when no layout lists it. */
export function terminalTabNameOf(session: string): string | null {
  return terminalTabNames(useViewerStore.getState()).get(session)?.trim() || null;
}
