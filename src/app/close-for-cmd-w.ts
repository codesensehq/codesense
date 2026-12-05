// SPDX-License-Identifier: MIT
/**
 * The one ⌘W decision. `main` runs its cases from its capture-phase keydown (`App.tsx`), in
 * this order: an Agents row popup and the worktree editor close themselves; then a maximized
 * overlay, the no-team tab, a run output, a focused tile's tab, the focused terminal tab, the
 * active file tab and, last, a hop to the team's first root; with nothing left the window
 * closes as the OS closes it.
 *
 * A satellite runs only its own tail case, from its keys and from its frames'
 * `codesense:close-tab`: a `tab` satellite closes its item, an empty one closes its window, and a
 * `shell` one (a workspace or group) closes a maximized overlay, then the focused tile's tab, then
 * itself. A kind it does not name closes nothing. ⌘W never forwards to `main`.
 */
import { closeAgentResult } from "@/features/viewer/components/agent-result-panel";
import { isRunOutputFocused } from "@/features/viewer/components/agent-run-output-host";
import { closeActiveTerminalTab } from "@/features/viewer/lib/terminal-close";
import { closeFocusedTab } from "@/features/viewer/lib/tile-key-actions";
import { closeFocusedFileAreaTab } from "@/features/shell/file-area/file-area";
import { closeActiveFileTab } from "@/shared/lib/close-active-file-tab";
import { exitTopmostOverlay, isRowPopupFocused, isTerminalFocused } from "@/shared/lib/focus-utils";
import {
  firstRootIdForTeam,
  getActiveTeamKey,
  ROOT_NO_REPOS_SENTINEL,
  teamKeyHasTeam,
} from "@/shared/lib/team-key";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";

/** What `main`'s cases read and do, each asked only when the cases before it did not close. */
export interface MainCmdWCases {
  rowPopupFocused(): boolean;
  inWorktreeEditor(): boolean;
  /** Closes a maximized surface in front; false when none is. */
  exitOverlay(): boolean;
  /** The active tab of the no-team tab host, with no team open; null otherwise. */
  noTeamTab(): string | null;
  closeNoTeamTab(tab: string): void;
  runOutputFocused(): boolean;
  closeRunOutput(): void;
  /** With tiles on, closes the shown tab of the tile with keyboard focus; false when none has. */
  closeFocusedTile(): boolean;
  terminalFocused(): boolean;
  /** The default terminal close: Hide when running, End when idle. */
  closeTerminalTab(): void;
  activeFileTab(): string | null;
  closeFileTab(tab: string): void;
  /** The team's first root when the team has workspaces and it is not the active one. */
  rootToFocus(): string | null;
  focusRoot(id: string): void;
}

export type CmdWContext =
  | { window: "main"; cases: MainCmdWCases }
  | {
      window: "satellite";
      /** What the satellite shows: `tab` or `empty`; any other kind closes nothing. */
      kind: string;
      closeItem(): void;
      closeWindow(): void;
      /** A `shell` satellite's cases before the window close: closes a maximized surface in
       *  front; false when none is. */
      exitOverlay?(): boolean;
      /** A `shell` satellite: closes the shown tab of the tile with keyboard focus, the last tab
       *  closing the tile; false when none has. */
      closeFocusedTile?(): boolean;
    };

/** `handled`: ⌘W did its work here, so the key is prevented. `pass`: leave the key alone, for
 *  the surface that closes itself or, with nothing to close in `main`, for the OS. */
export type CmdWOutcome = "handled" | "pass";

export function closeForCmdW(ctx: CmdWContext): CmdWOutcome {
  if (ctx.window === "satellite") {
    if (ctx.kind === "tab") ctx.closeItem();
    else if (ctx.kind === "empty") ctx.closeWindow();
    else if (ctx.kind === "shell") {
      // The overlay, then the focused tile's tab; with neither, the window closes.
      if (!ctx.exitOverlay?.() && !ctx.closeFocusedTile?.()) ctx.closeWindow();
    }
    return "handled";
  }
  const c = ctx.cases;
  if (c.rowPopupFocused() || c.inWorktreeEditor()) return "pass";
  if (c.exitOverlay()) return "handled";
  const noTeamTab = c.noTeamTab();
  if (noTeamTab) {
    c.closeNoTeamTab(noTeamTab);
    return "handled";
  }
  if (c.runOutputFocused()) {
    c.closeRunOutput();
    return "handled";
  }
  if (c.closeFocusedTile()) return "handled";
  if (c.terminalFocused()) {
    c.closeTerminalTab();
    return "handled";
  }
  const fileTab = c.activeFileTab();
  if (fileTab) {
    c.closeFileTab(fileTab);
    return "handled";
  }
  const root = c.rootToFocus();
  if (root !== null) {
    c.focusRoot(root);
    return "handled";
  }
  return "pass";
}

/** `main`'s cases, over its stores and focus. */
export function mainCmdWCases(): MainCmdWCases {
  return {
    rowPopupFocused: isRowPopupFocused,
    // The worktree code editor closes its own tabs on ⌘W (with its unsaved-changes guard); its
    // handler runs after `main`'s capture-phase one.
    inWorktreeEditor: () =>
      !!(document.activeElement as HTMLElement | null)?.closest?.("[data-worktree-editor]"),
    exitOverlay: () => exitTopmostOverlay(),
    noTeamTab: () =>
      teamKeyHasTeam(getActiveTeamKey()) ? null : (useUiStore.getState().noTeamActiveTab ?? null),
    closeNoTeamTab: (tab) => useUiStore.getState().closeNoTeamTab(tab),
    runOutputFocused: isRunOutputFocused,
    closeRunOutput: closeAgentResult,
    // The file area's shown tab, with focus in the area; else the focused tile's.
    closeFocusedTile: () => closeFocusedFileAreaTab() || closeFocusedTab(),
    terminalFocused: isTerminalFocused,
    closeTerminalTab: () => void closeActiveTerminalTab(getActiveTeamKey()),
    // The close gates on the active tab alone; `closeActiveFileTab` is the one close every
    // affordance routes through.
    activeFileTab: () => useViewerStore.getState().activeTab[getActiveTeamKey()] ?? null,
    closeFileTab: closeActiveFileTab,
    rootToFocus: () => {
      const state = useViewerStore.getState();
      const teamKey = getActiveTeamKey();
      if ((state.workspaces[teamKey] ?? []).length === 0) return null;
      const firstRootId = firstRootIdForTeam(teamKey, state.workspaces);
      return firstRootId !== ROOT_NO_REPOS_SENTINEL &&
        firstRootId !== state.activeWorkspace[teamKey]
        ? firstRootId
        : null;
    },
    focusRoot: (id) => useViewerStore.getState().switchWorkspace(getActiveTeamKey(), id),
  };
}
