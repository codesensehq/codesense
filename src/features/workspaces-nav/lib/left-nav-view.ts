// SPDX-License-Identifier: MIT
/**
 * Which view the left nav shows: Context, Agents or Workspaces, in that order. Launch always
 * lands on Workspaces, the workspace view; a choice is kept per local profile until the app
 * quits. With tiles off the nav is today's nav, Context only. The person can hide the Context
 * tab (Settings): the file list then shows in the workspace view's Files section, and what
 * would show it on Context (a reveal, the Context tab's key) opens that section instead.
 */
import { useEffect, useState } from "react";
import { create } from "zustand";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useLocalProfileStore } from "@/shared/stores/local-profile-store";
import { navDrawnCollapsed } from "@/shared/stores/nav-drawn";
import { useViewerStore, type ViewerSettings } from "@/shared/stores/viewer-store";

export type LeftNavView = "agents" | "context" | "workspaces";

/** The nav's views in the order they show: Context first, then Agents, then Workspaces. */
export const LEFT_NAV_VIEWS: readonly { id: LeftNavView; label: string }[] = [
  { id: "context", label: "Context" },
  { id: "agents", label: "Agents" },
  { id: "workspaces", label: "Workspaces" },
];

/** Where launch lands: the workspace view, with the tree of every workspace. */
const DEFAULT_VIEW: LeftNavView = "workspaces";

/** Whether the nav offers its Context tab: unless the person hid it. */
export const contextTabShown = (settings: Pick<ViewerSettings, "contextTab">): boolean =>
  settings.contextTab !== false;

/** The views the switch offers: every view, or all but Context while it is hidden. */
export function navViewsOf(contextTab: boolean): readonly { id: LeftNavView; label: string }[] {
  return contextTab ? LEFT_NAV_VIEWS : LEFT_NAV_VIEWS.filter((v) => v.id !== "context");
}

/** The view the nav shows for a choice: a Context choice shows Workspaces while it is hidden. */
const shownView = (view: LeftNavView, contextTab: boolean): LeftNavView =>
  view === "context" && !contextTab ? "workspaces" : view;

export const useLeftNavViewStore = create<{
  byProfile: Record<string, LeftNavView>;
  setView: (principal: string, view: LeftNavView) => void;
}>((set, get) => ({
  byProfile: {},
  setView: (principal, view) => set({ byProfile: { ...get().byProfile, [principal]: view } }),
}));

/** The workspace view's Files section, in the saved fold state (`agentsPaneFolds`, which keeps
 *  only folds): unfolded the first time, then as the person last left it. */
const FILES_FOLD_KEY = "#nav-files-fold";

/** Whether the workspace view's Files section is unfolded, and a setter. */
export function useFilesOpen(): [boolean, (open: boolean) => void] {
  const open = useViewerStore((s) => s.agentsPaneFolds[FILES_FOLD_KEY] !== true);
  return [open, setFilesOpen];
}

/** {@link useFilesOpen}, read outside React. */
export function filesOpenNow(): boolean {
  return useViewerStore.getState().agentsPaneFolds[FILES_FOLD_KEY] !== true;
}

/** Unfolds or folds the workspace view's Files section, and keeps the choice. */
export function setFilesOpen(open: boolean): void {
  useViewerStore.getState().setAgentsPaneFold(FILES_FOLD_KEY, !open);
}

const NO_PROFILE = "";

/** The view the active profile chose, or Workspaces. */
export function useLeftNavView(): [LeftNavView, (view: LeftNavView) => void] {
  const principal = useLocalProfileStore((s) => s.status?.active?.principal) ?? NO_PROFILE;
  const chosen = useLeftNavViewStore((s) => s.byProfile[principal]) ?? DEFAULT_VIEW;
  const contextTab = useViewerStore((s) => contextTabShown(s.settings));
  const setView = (next: LeftNavView) => useLeftNavViewStore.getState().setView(principal, next);
  return [shownView(chosen, contextTab), setView];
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
  const chosen = useLeftNavViewStore.getState().byProfile[principal] ?? DEFAULT_VIEW;
  return shownView(chosen, contextTabShown(useViewerStore.getState().settings));
}

/** Show `view` in the nav from outside it (a toast, a reveal path), for the active profile. */
export function showLeftNavView(view: LeftNavView): void {
  const principal = useLocalProfileStore.getState().status?.active?.principal ?? NO_PROFILE;
  useLeftNavViewStore.getState().setView(principal, view);
}

/** Opens `teamKey`'s nav if it was collapsed and shows `view` in it. With the Context tab
 *  hidden, Context is the workspace view's Files section, unfolded. */
export function openNavOn(teamKey: string, view: LeftNavView): void {
  const viewer = useViewerStore.getState();
  if (navDrawnCollapsed(viewer, teamKey)) viewer.setNavCollapsed(teamKey, false);
  const contextTab = contextTabShown(viewer.settings);
  if (view === "context" && !contextTab) setFilesOpen(true);
  showLeftNavView(shownView(view, contextTab));
}

/**
 * The nav hotkeys' one move: `view` is already showing in an open nav, so collapse it (the ⌘B
 * path); otherwise open the nav if it was collapsed and show `view`. With the Context tab hidden,
 * Context's key does so for the workspace view's Files section.
 */
export function showNavViewOrCollapse(teamKey: string, view: LeftNavView): void {
  const viewer = useViewerStore.getState();
  const files = view === "context" && !contextTabShown(viewer.settings);
  const showing = leftNavViewNow() === shownView(view, !files) && (!files || filesOpenNow());
  if (!navDrawnCollapsed(viewer, teamKey) && showing) {
    viewer.setNavCollapsed(teamKey, true);
    return;
  }
  openNavOn(teamKey, view);
}

/** Shows `filePath` in `teamKey`'s file list, opening a collapsed nav (`revealInNav`), and puts
 *  the list on screen: on Context, or with the Context tab hidden, in the workspace view's
 *  Files section. Returns whether it was revealed. */
export function showFileInNav(teamKey: string, filePath: string): boolean {
  const viewer = useViewerStore.getState();
  if (!viewer.revealInNav(teamKey, filePath, { expand: true })) return false;
  if (!contextTabShown(viewer.settings)) openNavOn(teamKey, "context");
  return true;
}
