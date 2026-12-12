// SPDX-License-Identifier: MIT
/**
 * The window's slot areas: each place that shows a workspace registers here while it is mounted,
 * by its id, whether it is the window's primary area, and its F6 stop. The primary area draws the
 * team's foreground tiles; any other area draws the workspace bound to it, or its empty state. Two
 * areas drawing the foreground would draw it twice, so a window holds one primary area.
 *
 * Any open workspace can be sent to any area (`sendWorkspaceToArea`). Any area but the primary one
 * gives it its own tile tree there, and the team's foreground stops drawing it; sent to the primary
 * area it is the foreground's again. A workspace is shown in one place: sent on, it moves; when it
 * leaves (`unbindArea`, a send that displaces it or sends it to the primary area, its area going
 * away, or its close) its tree folds back into its own leaf in the foreground as tabs.
 *
 * Nothing here names an area: every id comes from the place that registers it.
 */
import { create } from "zustand";

import { parseWorkspaceKey, workspaceKey } from "@/shared/lib/workspace-key";
import { setBoundWorkspaceShower, useViewerStore } from "@/shared/stores/viewer-store";
import {
  focusLandmarkStop,
  focusedLandmarkStop,
  subscribeLandmarkFocus,
  type AreaStop,
} from "@/shared/tiling/landmarks";
import { setFocusedAreaScopeReader, type TileScopeId } from "@/features/viewer/lib/tile-scope";
import { mayTakeFocus } from "@/shared/lib/unasked-focus";

/** A registered area: exactly these fields. */
export interface SlotArea {
  id: string;
  /** Whether it draws the team's foreground: the window's `main` region and `tiles` stop. */
  primary: boolean;
  /** Its F6 stop: `tiles` for the primary area, its own `area:‹id›` stop otherwise. */
  landmark: "tiles" | AreaStop;
  /** Shows the area when its place can be hidden, so a workspace placed in it is seen. */
  reveal?: () => void;
}

export interface SlotAreasState {
  areas: readonly SlotArea[];
  /** The workspace each area shows, by area id: a workspace key. */
  bindings: Record<string, TileScopeId>;
  /** The non-primary area whose stop holds focus, or held it last while focus is outside every
   *  stop (the command palette, a menu); null for the primary area or any other stop. */
  focused: string | null;
}

export const useSlotAreas = create<SlotAreasState>(() => ({
  areas: [],
  bindings: {},
  focused: null,
}));

/** An area's F6 stop, which its id and whether it is primary decide: no two areas share one. */
export function areaLandmark(id: string, primary: boolean): SlotArea["landmark"] {
  return primary ? "tiles" : `area:${id}`;
}

/**
 * Registers the area `id` until the returned unregister is called; its stop is derived
 * (`areaLandmark`). A second area with the same id, or a second primary area, is a programming
 * error and throws.
 */
export function registerSlotArea({ id, primary, reveal }: Omit<SlotArea, "landmark">): () => void {
  const { areas } = useSlotAreas.getState();
  if (areas.some((a) => a.id === id)) throw new Error(`slot area ${id} is already registered`);
  const first = areas.find((a) => a.primary);
  if (primary && first) throw new Error(`slot area ${id}: ${first.id} is already the primary area`);
  const area: SlotArea = {
    id,
    primary,
    landmark: areaLandmark(id, primary),
    ...(reveal ? { reveal } : {}),
  };
  hookViewer();
  useSlotAreas.setState((s) => ({ areas: [...s.areas, area] }));
  return () => {
    // An area going away gives its workspace back to the foreground, so nothing is hidden.
    if (useSlotAreas.getState().bindings[id] !== undefined) unbindArea(id);
    leaveAreaFocus(id);
    useSlotAreas.setState((s) => ({ areas: s.areas.filter((a) => a !== area) }));
  };
}

/** The areas registered now, in registration order. */
export function slotAreas(): readonly SlotArea[] {
  return useSlotAreas.getState().areas;
}

/** Whether area `id` has a workspace to show: its scope once it registers; before that (its
 *  host still mounting, or not mounted at all), whether there is a team. */
export function areaShows(state: SlotAreasState, id: string, teamKey: string | null): boolean {
  if (!state.areas.some((a) => a.id === id)) return teamKey !== null;
  return areaScope(state, id, teamKey) !== null;
}

/** The scope area `id` draws: the team's (`teamKey`) for the primary area, the bound workspace's
 *  for a bound one, else null (it shows its empty state). */
export function areaScope(
  state: SlotAreasState,
  id: string,
  teamKey: string | null,
): TileScopeId | null {
  const area = state.areas.find((a) => a.id === id);
  if (!area) return null;
  if (area.primary) return teamKey;
  return state.bindings[id] ?? null;
}

/** The workspace key of `teamKey`'s open workspace `workspaceId` (the scope id its own tree has),
 *  or null when it isn't open: the id `sendWorkspaceToArea` takes, from the pair
 *  `activateTrayWorkspace` takes. */
export function workspaceScopeOf(teamKey: string, workspaceId: string): TileScopeId | null {
  const ws = useViewerStore.getState().workspaces[teamKey]?.find((w) => w.id === workspaceId);
  return ws ? workspaceKey(teamKey, ws) : null;
}

/** The area showing `teamKey`'s workspace `workspaceId`, or null when none does. */
export function areaOfWorkspace(teamKey: string, workspaceId: string): string | null {
  const key = workspaceScopeOf(teamKey, workspaceId);
  return key ? areaShowing(useSlotAreas.getState(), key) : null;
}

/** The area `state` binds the workspace `key` to, or null (the primary area draws it). */
export function areaShowing(state: SlotAreasState, key: TileScopeId): string | null {
  return Object.entries(state.bindings).find(([, bound]) => bound === key)?.[0] ?? null;
}

/**
 * Shows the workspace with key `key` in area `areaId`, with its own tile tree. A workspace another
 * area shows moves here, its tree kept; one this area showed leaves first, folded back into the
 * foreground. Sent to the primary area, it is shown in the foreground (`showInForeground`).
 * Sending to an area that isn't registered is a programming error and throws. False, changing
 * nothing, for a key that names no open workspace.
 */
export function sendWorkspaceToArea(key: TileScopeId, areaId: string): boolean {
  const state = useSlotAreas.getState();
  const area = state.areas.find((a) => a.id === areaId);
  if (!area) throw new Error(`slot area ${areaId} is not registered`);
  if (area.primary) return showInForeground(key, area);
  const shown = state.bindings[areaId];
  if (shown === key) return true;
  const from = areaShowing(state, key);
  if (!from && !useViewerStore.getState().openWorkspaceScope(key)) return false;
  if (shown !== undefined) useViewerStore.getState().closeWorkspaceScope(shown);
  useSlotAreas.setState((s) => {
    const bindings = { ...s.bindings, [areaId]: key };
    if (from) delete bindings[from];
    return { bindings };
  });
  return true;
}

/**
 * The primary area draws the team's foreground, which holds every workspace no other area shows.
 * So the workspace leaves the area that shows it, if one does (`unbindArea`: its tree folds into
 * tabs of its own leaf, which no undo brings back), then is activated in the foreground, and the
 * primary area takes focus. It reads only that the area is primary, never which one it is.
 */
function showInForeground(key: TileScopeId, area: SlotArea): boolean {
  const teamKey = parseWorkspaceKey(key)?.teamKey;
  const ws = teamKey
    ? useViewerStore.getState().workspaces[teamKey]?.find((w) => workspaceKey(teamKey, w) === key)
    : undefined;
  if (!teamKey || !ws) return false;
  const from = areaShowing(useSlotAreas.getState(), key);
  if (from) unbindArea(from);
  useViewerStore.getState().activateTrayWorkspace(teamKey, ws.id);
  focusLandmarkStop(area.landmark);
  return true;
}

/** Area `areaId` stops showing its workspace, which folds back into its own leaf in the
 *  foreground; the area shows its empty state. Records no undo step. */
export function unbindArea(areaId: string): void {
  const key = useSlotAreas.getState().bindings[areaId];
  if (key === undefined) return;
  useSlotAreas.setState((s) => {
    const { [areaId]: _left, ...bindings } = s.bindings;
    return { bindings };
  });
  useViewerStore.getState().closeWorkspaceScope(key);
}

let viewerHooked = false;
/** A popup over the window: focus in one is still the area's it opened from. */
const POPUP =
  "[role='dialog'], [role='menu'], [role='listbox'], [data-radix-popper-content-wrapper]";
/** The element that held focus in the focused area when focus last moved there. */
let heldBy: Element | null = null;
/** A focus move that left focus on the page waits for it to land (`followFocus`). */
let landing = false;

/** Focus is on the page, on nothing: what held it went (an edge that hid, a tile that closed). */
export const onPage = () => !document.activeElement || document.activeElement === document.body;

/** Focus left the area with what held it: gone, with focus on the page. */
const heldByGone = () => !!heldBy && !heldBy.isConnected && onPage();

/** The area focus is in, or was last in (see `SlotAreasState.focused`); none once the element that
 *  held it is gone with focus left on the page (its tile closed under it), which no focus event
 *  tells. A read: the store lets that area go after it, so what follows `focused` (the native
 *  menu) hears of it without a write in the middle of whatever read it. */
export function focusedSlotArea(): string | null {
  const { focused } = useSlotAreas.getState();
  if (focused === null || !heldByGone()) return focused;
  queueMicrotask(() => {
    if (!heldByGone()) return;
    heldBy = null;
    useSlotAreas.setState({ focused: null });
  });
  return null;
}

/** Area `id` no longer holds focus: it hid or went away. */
export function leaveAreaFocus(id: string): void {
  if (useSlotAreas.getState().focused !== id) return;
  heldBy = null;
  useSlotAreas.setState({ focused: null });
}

/** Follows a focus move into or out of a stop. Leaving a stop, focus is on the page until it
 *  lands, so where it went is read once it has (`settleFocus`). */
function followFocus(): void {
  if (!onPage()) return settleFocus();
  if (landing) return;
  landing = true;
  setTimeout(() => {
    landing = false;
    settleFocus();
  }, 0);
}

/** Records the area whose stop holds focus (see `SlotAreasState.focused`): in a popup, the area
 *  it came from is kept; on the page, or in any other stop, none. */
function settleFocus(): void {
  const active = document.activeElement;
  const stop = focusedLandmarkStop();
  if (stop === null && !onPage() && active?.closest(POPUP)) return;
  const focused =
    stop === null
      ? null
      : (useSlotAreas.getState().areas.find((a) => !a.primary && a.landmark === stop)?.id ?? null);
  heldBy = focused === null ? null : active;
  if (focused !== useSlotAreas.getState().focused) useSlotAreas.setState({ focused });
}

/** Hooks the viewer store once, on the first area's registration: until an area registers, no
 *  workspace can be bound, so importing this module reads nothing of the store's. */
function hookViewer(): void {
  if (viewerHooked) return;
  viewerHooked = true;
  // A workspace's tree goes when it closes, its team closes or its key changes (a renamed team, a
  // story whose id arrived): its area goes back to empty.
  useViewerStore.subscribe((viewer) => {
    const { bindings } = useSlotAreas.getState();
    for (const [areaId, key] of Object.entries(bindings)) {
      if (!Object.hasOwn(viewer.workspaceTileLayout, key)) {
        useSlotAreas.setState((s) => {
          const { [areaId]: _left, ...rest } = s.bindings;
          return { bindings: rest };
        });
      }
    }
  });

  // The tile keys act on the tree of the area focus is in: a bound area's own tree, else the
  // foreground. It follows the stops' focus moves (`subscribeLandmarkFocus`). Focus in a popup
  // over the window (the command palette, a menu) keeps the area it came from, so a command run
  // there acts where focus was. Focus left on the page (its tile closed under it, a click on
  // nothing) holds no area: the keys go back to the foreground.
  subscribeLandmarkFocus(followFocus);
  setFocusedAreaScopeReader(() => {
    const focused = focusedSlotArea();
    return focused === null ? null : (useSlotAreas.getState().bindings[focused] ?? null);
  });

  // Activating a workspace an area shows focuses that area; an agent's switch only where the
  // keyboard is free.
  setBoundWorkspaceShower((key) => {
    const state = useSlotAreas.getState();
    const areaId = areaShowing(state, key);
    const area = areaId ? state.areas.find((a) => a.id === areaId) : undefined;
    if (area && mayTakeFocus(() => focusedLandmarkStop() === area.landmark))
      focusLandmarkStop(area.landmark);
  });
}
