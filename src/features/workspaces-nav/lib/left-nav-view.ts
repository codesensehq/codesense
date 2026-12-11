// SPDX-License-Identifier: MIT
/**
 * Which view the left nav shows: Context, Agents or Workspaces, in that order. The choice is kept per local
 * profile, so each person on this Mac comes back to the view they left. With tiles off the nav
 * is today's nav, Context only.
 */
import { useEffect, useState } from "react";
import { create } from "zustand";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useLocalProfileStore } from "@/shared/stores/local-profile-store";
import { navDrawnCollapsed } from "@/shared/stores/nav-drawn";
import { useViewerStore } from "@/shared/stores/viewer-store";

export type LeftNavView = "agents" | "context" | "workspaces";

/** The nav's views in the order they show: Context first, then Agents, then Workspaces. */
export const LEFT_NAV_VIEWS: readonly { id: LeftNavView; label: string }[] = [
  { id: "context", label: "Context" },
  { id: "agents", label: "Agents" },
  { id: "workspaces", label: "Workspaces" },
];

const STORAGE_KEY = "codesense.left-nav-view";
/** The Workspaces list is the one list of workspaces, so the nav opens on it until the person
 *  picks another view; a saved choice is kept. */
const DEFAULT_VIEW: LeftNavView = "workspaces";

const isView = (value: unknown): value is LeftNavView => LEFT_NAV_VIEWS.some((v) => v.id === value);

/** Each profile's choice, by principal. A bad entry reads as never chosen. */
export function readNavViews(raw: string | null): Record<string, LeftNavView> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => isView(v))) as Record<
      string,
      LeftNavView
    >;
  } catch {
    return {};
  }
}

function load(): Record<string, LeftNavView> {
  try {
    return readNavViews(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return {};
  }
}

export const useLeftNavViewStore = create<{
  byProfile: Record<string, LeftNavView>;
  setView: (principal: string, view: LeftNavView) => void;
}>((set, get) => ({
  byProfile: load(),
  setView: (principal, view) => {
    const byProfile = { ...get().byProfile, [principal]: view };
    set({ byProfile });
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(byProfile));
    } catch {
      // A failed write only loses the choice on the next launch.
    }
  },
}));

const NO_PROFILE = "";

/** The view the active profile chose, or Workspaces. */
export function useLeftNavView(): [LeftNavView, (view: LeftNavView) => void] {
  const principal = useLocalProfileStore((s) => s.status?.active?.principal) ?? NO_PROFILE;
  const view = useLeftNavViewStore((s) => s.byProfile[principal]) ?? DEFAULT_VIEW;
  const setView = (next: LeftNavView) => useLeftNavViewStore.getState().setView(principal, next);
  return [view, setView];
}

/** Whether the nav offers its three views: tiles on, read once. Null until read. */
export function useNavViewsOn(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void tilesEnabled().then((enabled) => {
      if (live) setOn(enabled);
    });
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/**
 * Whether `teamKey`'s open nav shows its Agents view. The dock beside the CLI folds its list
 * then, so the same agents never show twice; it comes back when the nav shows another view or
 * folds.
 */
export function useNavShowsAgents(teamKey: string): boolean {
  const [view] = useLeftNavView();
  const on = useNavViewsOn();
  // Read the fold only when it matters: off Agents, nothing here changes with it.
  const collapsed = useViewerStore((s) => view === "agents" && navDrawnCollapsed(s, teamKey));
  return on === true && view === "agents" && !collapsed;
}

/** The view the active profile's nav shows now, read outside React. */
export function leftNavViewNow(): LeftNavView {
  const principal = useLocalProfileStore.getState().status?.active?.principal ?? NO_PROFILE;
  return useLeftNavViewStore.getState().byProfile[principal] ?? DEFAULT_VIEW;
}

/** Show `view` in the nav from outside it (a toast, a reveal path), for the active profile. */
export function showLeftNavView(view: LeftNavView): void {
  const principal = useLocalProfileStore.getState().status?.active?.principal ?? NO_PROFILE;
  useLeftNavViewStore.getState().setView(principal, view);
}

/** Opens `teamKey`'s nav if it was collapsed and shows `view` in it. */
export function openNavOn(teamKey: string, view: LeftNavView): void {
  const viewer = useViewerStore.getState();
  if (navDrawnCollapsed(viewer, teamKey)) viewer.setNavCollapsed(teamKey, false);
  showLeftNavView(view);
}

/**
 * The nav hotkeys' one move: `view` is already showing in an open nav, so collapse it (the ⌘B
 * path); otherwise open the nav if it was collapsed and show `view`.
 */
export function showNavViewOrCollapse(teamKey: string, view: LeftNavView): void {
  const viewer = useViewerStore.getState();
  const principal = useLocalProfileStore.getState().status?.active?.principal ?? NO_PROFILE;
  const shown = useLeftNavViewStore.getState().byProfile[principal] ?? DEFAULT_VIEW;
  const collapsed = navDrawnCollapsed(viewer, teamKey);
  if (!collapsed && shown === view) {
    viewer.setNavCollapsed(teamKey, true);
    return;
  }
  openNavOn(teamKey, view);
}
