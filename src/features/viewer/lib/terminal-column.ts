// SPDX-License-Identifier: MIT
import type { PaneType } from "@/shared/lib/focus-utils";

/** The slice of viewer state that decides whether the terminal column (the CLI
 *  panel with its agents list) is on screen. One setting for every team (D39). */
export interface TerminalColumnState {
  /** The store's `LayoutMode` ("console" | "shared" | "viewer"), kept structural so this
   *  seam file needs no store import. */
  layoutMode: string | null;
  terminalVisible: boolean;
  /** The store's terminal layout, for its `bottomSlot` mirror (see {@link isBottomSlot}).
   *  Optional so a hand-built state reads as the classic pane. */
  terminalLayout?: BottomSlotState["terminalLayout"];
}

/** The bottom slot's area id: its tiles carry it, and so does its F6 stop (`area:bottom`). */
export const BOTTOM_AREA = "bottom";

/** The slice that says whether the bottom of the window is a workspace slot. */
export interface BottomSlotState {
  terminalLayout?: { bottomSlot?: boolean; mainSlot?: boolean; rightSlot?: boolean };
}

/**
 * Whether the bottom of the window is a workspace slot this session (`tilesBottomSlot`, mirrored
 * once at boot into the store's `terminalLayout.bottomSlot`). The slot shows unless ⌘\ hid it, as
 * it hid the pane (the collapsed `viewer` layout), and fills the window below the title bar in the
 * full-screen `console` layout (⌘⇧\), in either panel mode. Its readers below ignore the saved
 * `terminalVisible`, and the writers of that field keep writing it, so turning the slot off gives
 * back the pane as they left it.
 */
export function isBottomSlot(s: BottomSlotState): boolean {
  return s.terminalLayout?.bottomSlot === true;
}

/**
 * Whether main's content area is a workspace slot this session (`tilesMainWorkspace`, mirrored
 * once at boot into the store's `terminalLayout.mainSlot`). It needs the bottom slot: with that
 * off it reads as off, so the window is the bottom slot's alone.
 */
export function isMainSlot(s: BottomSlotState): boolean {
  return isBottomSlot(s) && s.terminalLayout?.mainSlot === true;
}

/**
 * Whether the right bar steps aside for a workspace slot this session (`tilesRightSlotEnabled`,
 * mirrored once at boot into the store's `terminalLayout.rightSlot`). It follows the bottom slot:
 * wherever the bottom is a slot, so is the right, with no setting of its own.
 */
export function isRightSlot(s: BottomSlotState): boolean {
  return isBottomSlot(s) && s.terminalLayout?.rightSlot === true;
}

/**
 * Whether the terminal column is on screen: always in full-screen CLI,
 * never in the collapsed ("viewer") layout, otherwise as `terminalVisible` says.
 * The one predicate behind "the CLI is closed" — the Agents control, the agents
 * list and the bar's reopen all read it, so they can't disagree. The bottom slot
 * shows with a team unless it is collapsed.
 */
export function isTerminalColumnShown(s: TerminalColumnState, hasTeam = true): boolean {
  if (!hasTeam) return false;
  if (isBottomSlot(s)) return s.layoutMode !== "viewer";
  if (s.layoutMode === "console") return true;
  if (s.layoutMode === "viewer") return false;
  return s.terminalVisible;
}

/**
 * Whether the terminal shows as a split below the viewer: the terminal is
 * visible and the layout is not full-screen CLI (which has no split). The workbench
 * sizes the viewer and the terminal section by this predicate, so anything laid out
 * against the split agrees with what is on screen.
 */
export function isTerminalSplitShown(s: TerminalColumnState, hasTeam = true): boolean {
  return !isConsoleLayout(s, hasTeam) && isTerminalColumnShown(s, hasTeam);
}

/** Full-screen CLI needs a shown team; saved chrome alone cannot hide the empty-state ladder.
 *  The bottom slot's full screen is the same layout, so it hides main and the divider too. */
export function isConsoleLayout(
  s: Pick<TerminalColumnState, "layoutMode" | "terminalLayout">,
  hasTeam = true,
): boolean {
  return hasTeam && s.layoutMode === "console";
}

/** The saved `terminalVisible` as the bottom's readers see it: the slot is visible unless
 *  collapsed. */
export function isTerminalVisible(
  s: Pick<TerminalColumnState, "layoutMode" | "terminalVisible" | "terminalLayout">,
): boolean {
  return isBottomSlot(s) ? s.layoutMode !== "viewer" : s.terminalVisible;
}

/** Whether a new workspace opens in the bottom slot: it is on and main hosts no workspace. With
 *  main's slot on, a new workspace opens in main. */
export function opensInBottom(s: BottomSlotState): boolean {
  return isBottomSlot(s) && !isMainSlot(s);
}

/**
 * The panes ⌘` cycles through, in order: the viewer unless the CLI is full screen, the terminal
 * unless the layout is collapsed ("viewer"), then the scratch note while it is open. The bottom
 * slot shows beside the viewer whatever layout is saved, so the list holds both and the cycle never
 * has to restore a layout (which would rewrite the saved one).
 */
export function cyclePanesOf(
  s: Pick<TerminalColumnState, "layoutMode" | "terminalLayout"> & { rightPaneOpen: boolean },
): PaneType[] {
  const panes: PaneType[] = [];
  if (!isConsoleLayout(s)) panes.push("file");
  if (isBottomSlot(s) || s.layoutMode !== "viewer") panes.push("terminal");
  if (s.rightPaneOpen) panes.push("scratch-note");
  return panes;
}

/** What "New workspace" reads: while a new workspace opens in the bottom slot
 *  ({@link opensInBottom}) it names the place, since main shows no workspace then. */
export function newWorkspaceLabel(bottomSlot: boolean): string {
  return bottomSlot ? "New workspace in Bottom" : "New workspace";
}

/** What a closed workspace's Open reads: "Open below" while workspaces open below main, and
 *  "Open" while main's slot ({@link isMainSlot}), the primary area, shows them. */
export function openWorkspaceLabel(mainSlot: boolean): string {
  return mainSlot ? "Open" : "Open below";
}
