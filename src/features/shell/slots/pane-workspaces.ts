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
import { getActiveTeamKey } from "@/shared/lib/team-key";
import {
  recordPaneChange,
  setPaneBindings,
  type LayoutActor,
} from "@/features/viewer/lib/tile-key-actions";
import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import {
  readSavedPaneWorkspaces,
  SAVED_PANE_WORKSPACES_KEY,
} from "@/shared/stores/saved-pane-workspaces";

import { sendWorkspaceToArea, unbindArea, useSlotAreas, workspaceScopeOf } from "./slot-areas";
import { whenAreaRegistered } from "./slot-defaults";

const AREA_OF = { right: RIGHT_AREA, bottom: BOTTOM_AREA } as const;
type Pane = keyof typeof AREA_OF;
const PANES = Object.keys(AREA_OF) as Pane[];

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

/** Shows workspace `key` in `pane`, or empties and hides it with none: the one way a pane
 *  changes, for a request, a restart and an undo alike. A restart (`show: false`) binds the
 *  workspace and leaves the pane shown or hidden as the person left it. False when the workspace
 *  isn't open. */
function setPane(pane: Pane, key: string | undefined, { show = true } = {}): boolean {
  const area = AREA_OF[pane];
  if (key === undefined) {
    if (useSlotAreas.getState().bindings[area] !== undefined) unbindArea(area);
    setPaneShown(pane, false);
    return true;
  }
  if (!sendWorkspaceToArea(key, area)) return false;
  if (show) setPaneShown(pane, true);
  return true;
}

/** Who asked: the agent a request names, else the person. */
const actorOf = (session: unknown): LayoutActor =>
  typeof session === "string" && session ? { kind: "agent", id: session } : { kind: "person" };

/** Shows saved workspace `ref` (an id or a name) in `pane`, as one undo step by `by`; throws a
 *  message the tool returns. With no `by` (a restart putting back what the pane showed) it is no
 *  step, and the pane stays shown or hidden as it was. */
async function showInPane(
  ref: string,
  pane: Pane,
  by: LayoutActor | null,
): Promise<{ workspace: string; pane: Pane }> {
  const row = namedWorkspaceById(ref) ?? namedWorkspaceByName(ref);
  if (!row) throw new Error(`No workspace ${ref}; see workspace_list`);
  const teamKey = await openSavedWorkspaceAside(row.id);
  const key = teamKey ? workspaceScopeOf(teamKey, row.id) : null;
  const shown =
    teamKey &&
    key &&
    (by
      ? recordPaneChange(teamKey, () => setPane(pane, key), by)
      : setPane(pane, key, { show: false }));
  if (!shown) throw new Error(`${row.name} could not be opened in the ${pane} pane`);
  return { workspace: row.name, pane };
}

/** Empties `pane` and hides it, as one undo step by `by`. */
function closePane(pane: Pane, by: LayoutActor): { pane: Pane; closed: string | null } {
  const id = workspaceIdOf(useSlotAreas.getState().bindings[AREA_OF[pane]]);
  recordPaneChange(getActiveTeamKey(), () => setPane(pane, undefined), by);
  return { pane, closed: id ? (namedWorkspaceById(id)?.name ?? id) : null };
}

/** The `pane.*` requests the Rust pane tools send. */
export function handlePaneRequest(
  op: string,
  args: Record<string, unknown>,
): Promise<unknown> | unknown {
  const pane = paneOf(args.pane);
  const by = actorOf(args.session);
  if (op === "pane.openWorkspace") return showInPane(String(args.workspace ?? ""), pane, by);
  if (op === "pane.close") return closePane(pane, by);
  throw new Error(`Unknown pane request ${op}`);
}

/** Keeps what each pane shows, by saved workspace id. A pane the start couldn't put back
 *  (`unrestored`: its workspace not ready, gone or refused) keeps its saved one until the pane
 *  shows another. Returns the unsubscribe. */
function keepPaneWorkspaces(unrestored: Partial<Record<Pane, string>>): () => void {
  let last = "";
  const kept = { ...unrestored };
  return useSlotAreas.subscribe(({ bindings }) => {
    const saved: Partial<Record<Pane, string>> = {};
    for (const pane of PANES) {
      const id = workspaceIdOf(bindings[AREA_OF[pane]]);
      if (id) delete kept[pane];
      const keep = id ?? kept[pane];
      if (keep) saved[pane] = keep;
    }
    const text = JSON.stringify(saved);
    if (text === last) return;
    last = text;
    try {
      localStorage.setItem(SAVED_PANE_WORKSPACES_KEY, text);
    } catch {
      // Kept for this run only when storage is unavailable.
    }
  });
}

// The layout undo reads and puts back each pane's workspace through these.
setPaneBindings({
  read: (teamKey) => {
    const { bindings } = useSlotAreas.getState();
    const areas: Record<string, string> = {};
    for (const pane of PANES) {
      const key = bindings[AREA_OF[pane]];
      if (key && parseWorkspaceKey(key)?.teamKey === teamKey) areas[AREA_OF[pane]] = key;
    }
    return areas;
  },
  // Only a pane the step changed moves: one it never touched (empty in both snapshots, or
  // showing another team's workspace) stays as it is, shown or hidden. A pane whose area isn't
  // mounted now has nowhere to show a workspace: it is skipped, so the rest of the step still
  // applies.
  apply: (teamKey, areas) => {
    const { bindings, areas: registered } = useSlotAreas.getState();
    for (const pane of PANES) {
      if (!registered.some((a) => a.id === AREA_OF[pane])) continue;
      const now = bindings[AREA_OF[pane]];
      const want = areas[AREA_OF[pane]];
      if (now === want) continue;
      if (want === undefined && now && parseWorkspaceKey(now)?.teamKey !== teamKey) continue;
      setPane(pane, want);
    }
  },
});

let restored = false;

/** Once per app start: puts back what each pane showed, then keeps it as it changes. */
export async function restorePaneWorkspaces(): Promise<void> {
  if (restored) return;
  restored = true;
  const saved = readSavedPaneWorkspaces();
  if (await whenSavedWorkspacesReady()) {
    for (const pane of PANES) {
      const id = saved[pane];
      if (!id || !(await whenAreaRegistered(AREA_OF[pane]))) continue;
      if (useSlotAreas.getState().bindings[AREA_OF[pane]] !== undefined) continue;
      await showInPane(id, pane, null).catch(() => {});
    }
  }
  const { bindings } = useSlotAreas.getState();
  const unrestored: Partial<Record<Pane, string>> = {};
  for (const pane of PANES) {
    const id = saved[pane];
    if (id && workspaceIdOf(bindings[AREA_OF[pane]]) === null) unrestored[pane] = id;
  }
  keepPaneWorkspaces(unrestored);
}
