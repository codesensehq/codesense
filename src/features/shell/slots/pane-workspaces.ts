// SPDX-License-Identifier: MIT
/**
 * The right and bottom panes as an agent sets them up: `pane_open` with a workspace shows that
 * workspace in a pane with its own tiles (`sendWorkspaceToArea`: one workspace per pane, another
 * one there goes back to the foreground, one in the other pane moves here with its tree), opening
 * the pane if it was closed; `pane_close` empties a pane and hides it. Neither moves keyboard
 * focus. What each pane shows is kept on this Mac, and the next start puts it back.
 */
import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { BOTTOM_AREA } from "@/features/viewer/lib/terminal-column";
import {
  openSavedWorkspaceAside,
  whenSavedWorkspacesReady,
} from "@/features/viewer/lib/named-workspaces-app";
import { namedWorkspaceById, namedWorkspaceByName } from "@/shared/stores/named-workspaces";
import { setPanelVisible } from "@/shared/stores/panel-behaviour";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";

import { sendWorkspaceToArea, unbindArea, useSlotAreas, workspaceScopeOf } from "./slot-areas";
import { whenAreaRegistered } from "./slot-defaults";

const AREA_OF = { right: RIGHT_AREA, bottom: BOTTOM_AREA } as const;
type Pane = keyof typeof AREA_OF;
const PANES = Object.keys(AREA_OF) as Pane[];
const SAVED_KEY = "codesense.pane-workspaces";

function paneOf(value: unknown): Pane {
  if (value === "right" || value === "bottom") return value;
  throw new Error(`pane is right or bottom, not ${String(value)}`);
}

/** Shows a pane without taking focus: the right column, or the bottom's terminal section. */
function setPaneShown(pane: Pane, shown: boolean): void {
  if (pane === "right") return setPanelVisible("right", shown);
  const viewer = useViewerStore.getState();
  if (!shown) return viewer.setLayoutMode("viewer");
  if (viewer.layoutMode === "viewer") viewer.setLayoutMode(viewer.lastTerminalMode ?? "shared");
  else viewer.setTerminalVisible(true);
}

/** The id of the workspace an area's binding (a workspace key) shows, or null. */
function workspaceIdOf(key: string | undefined): string | null {
  const teamKey = key ? parseWorkspaceKey(key)?.teamKey : undefined;
  if (!teamKey) return null;
  const list = useViewerStore.getState().workspaces[teamKey] ?? [];
  return list.find((w) => workspaceKey(teamKey, w) === key)?.id ?? null;
}

/** Shows saved workspace `ref` (an id or a name) in `pane`; throws a message the tool returns. */
async function showInPane(ref: string, pane: Pane): Promise<{ workspace: string; pane: Pane }> {
  const row = namedWorkspaceById(ref) ?? namedWorkspaceByName(ref);
  if (!row) throw new Error(`No workspace ${ref}; see workspace_list`);
  const teamKey = await openSavedWorkspaceAside(row.id);
  const key = teamKey ? workspaceScopeOf(teamKey, row.id) : null;
  if (!key || !sendWorkspaceToArea(key, AREA_OF[pane])) {
    throw new Error(`${row.name} could not be opened in the ${pane} pane`);
  }
  setPaneShown(pane, true);
  return { workspace: row.name, pane };
}

/** Empties `pane` and hides it. */
function closePane(pane: Pane): { pane: Pane; closed: string | null } {
  const area = AREA_OF[pane];
  const id = workspaceIdOf(useSlotAreas.getState().bindings[area]);
  if (id) unbindArea(area);
  setPaneShown(pane, false);
  return { pane, closed: id ? (namedWorkspaceById(id)?.name ?? id) : null };
}

/** The `pane.*` requests the Rust pane tools send. */
export function handlePaneRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> | unknown {
  const pane = paneOf(args.pane);
  if (op === "pane.openWorkspace") return showInPane(String(args.workspace ?? ""), pane);
  if (op === "pane.close") return closePane(pane);
  throw new Error(`Unknown pane request ${op}`);
}

function readSaved(): Partial<Record<Pane, string>> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Partial<Record<Pane, string>>) : {};
  } catch {
    return {};
  }
}

/** Keeps what each pane shows, by saved workspace id. Returns the unsubscribe. */
function keepPaneWorkspaces(): () => void {
  let last = "";
  return useSlotAreas.subscribe(({ bindings }) => {
    const saved: Partial<Record<Pane, string>> = {};
    for (const pane of PANES) {
      const id = workspaceIdOf(bindings[AREA_OF[pane]]);
      if (id) saved[pane] = id;
    }
    const text = JSON.stringify(saved);
    if (text === last) return;
    last = text;
    try {
      localStorage.setItem(SAVED_KEY, text);
    } catch {
      // Kept for this run only when storage is unavailable.
    }
  });
}

let restored = false;

/** Once per app start: puts back what each pane showed, then keeps it as it changes. */
export async function restorePaneWorkspaces(): Promise<void> {
  if (restored) return;
  restored = true;
  const saved = readSaved();
  if (await whenSavedWorkspacesReady()) {
    for (const pane of PANES) {
      const id = saved[pane];
      if (!id || !(await whenAreaRegistered(AREA_OF[pane]))) continue;
      if (useSlotAreas.getState().bindings[AREA_OF[pane]] !== undefined) continue;
      await showInPane(id, pane).catch(() => {});
    }
  }
  keepPaneWorkspaces();
}
