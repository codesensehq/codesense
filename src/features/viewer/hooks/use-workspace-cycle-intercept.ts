// SPDX-License-Identifier: MIT
import { useEffect } from "react";
import { toast } from "sonner";

import { focusedWorkspaceOf } from "@/shared/hooks/use-active-workspace-context";
import { isRowPopupFocused, editorOwnsShortcut } from "@/shared/lib/focus-utils";
import {
  isDispatchable,
  unavailableHere,
  type DispatchGateState,
} from "@/shared/lib/shortcuts/is-dispatchable";
import { matchesKeystroke } from "@/shared/lib/shortcuts/keystroke";
import {
  resolveBindings,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
} from "@/shared/lib/shortcuts/registry";
import { isTerminalBracketKey } from "@/shared/lib/shortcuts/terminal-chord";
import { getActiveTeamKey, NO_TEAM_SENTINEL } from "@/shared/lib/team-key";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { getViewerState } from "@/features/viewer/lib/cli-workspace/store/viewer-access";

import { CLI_HOST_SELECTOR, inTerminalArea } from "../lib/cli-host";
import { tilesOnScreen } from "../lib/tile-key-actions";

/**
 * Document-level capture-phase keydown intercept for the navigation shortcuts
 * that would otherwise leak into the PTY — the critical AC-20 mitigation.
 *
 * These chords (Cmd+Opt+brackets, Cmd+Opt+arrows, digits, Cmd+Shift+brackets,
 * Cmd+Shift+Backspace) collide with shell-internal input (zsh/bash/vim/tmux
 * word-nav, cursor keys, digit combos) if they reach xterm.js. Registering at
 * document level with `capture: true` consumes the keystroke BEFORE xterm's own
 * keydown listener, so nothing leaks to the PTY.
 *
 * Gated on `event.target.closest('[data-xterm-host]')` with a matching
 * `data-repo-path` — only fires when the keystroke originates inside THIS repo's
 * terminal host. This covers both shared-mode and console-mode terminal subtrees
 * with a single mount site, eliminating ref-plumbing across layout modes.
 *
 * Every recognized chord dispatches through the registry action's `run()`, so the
 * command behavior lives in exactly ONE place (the registry) — the capture-phase
 * path and the bubble-phase `useShortcutHandler` invoke the same function. Adding
 * a new intercepted command is a single entry in the list below.
 *
 * Non-terminal keystrokes fall through to the bubble-phase `useShortcutHandler`. So does every
 * keystroke while focus is in a row popup of the Agents pane (the quick view, the inbox chat),
 * whose gate blocks the CLI's verbs there. A null `repoPath` (no active team) listens for
 * nothing. An empty repo path is a valid generic workspace.
 */

/** The registry action ids caught at capture phase before xterm sees them. Order
 *  is the match precedence (conflicts are prevented at the registry level via
 *  `findConflict`, so it only matters for genuine collisions). Exported so a parity
 *  test can assert every id resolves to a real `SHORTCUT_ACTIONS` entry — a drifted
 *  id would `preventDefault` the chord yet run nothing (silent key loss). */
export const PTY_INTERCEPTED_ACTION_IDS: readonly string[] = [
  "nav.context-back",
  "nav.context-forward",
  "viewer.cycle-workspace-next",
  "viewer.cycle-workspace-prev",
  "viewer.cycle-epic-next",
  "viewer.cycle-epic-prev",
  "viewer.cycle-terminal-tab-next",
  "viewer.cycle-terminal-tab-prev",
  "viewer.flip-last-workspace",
  ...Array.from({ length: 9 }, (_, i) => `viewer.jump-workspace-${i + 1}`),
  "viewer.focus-pane-left",
  "viewer.focus-pane-right",
  "viewer.focus-pane-up",
  "viewer.focus-pane-down",
  "viewer.hard-close-workspace",
  // Terminal tab verbs. ⌘T / ⌘F reach the bubble handler from xterm too, but are
  // claimed here so the viewer's own ⌘T / ⌘F listeners never also act on them;
  // ⌘⌥digits would otherwise be written to the PTY. Not F2 (rename): in the
  // terminal it is the running program's key; the bubble handler takes it on a pill.
  "viewer.new-terminal-tab",
  "viewer.new-terminal-on-machine",
  "viewer.split-terminal",
  "viewer.reopen-closed-tab",
  "viewer.find-in-terminal",
  "viewer.clear-terminal",
  "viewer.toggle-terminal-zoom",
  "viewer.focus-tile-question",
  ...Array.from({ length: 9 }, (_, i) => `viewer.jump-terminal-tab-${i + 1}`),
  // A tile's tab moves: with the tiles flag off they are unavailable, so xterm gets the chord.
  "viewer.move-tab-left",
  "viewer.move-tab-right",
  "viewer.move-tab-up",
  "viewer.move-tab-down",
  "viewer.move-tab-earlier",
  "viewer.move-tab-later",
  // A tile group's moves and spans (⌃⌥⌘ and ⌃⌘ arrows), tiles on and macOS only, as above.
  ...["left", "right", "up", "down"].flatMap((way) => [
    `viewer.move-tile-group-${way}`,
    `viewer.span-tile-group-${way}`,
  ]),
  // F6 and ⇧F6 leave the terminal for the next or previous region (tiles on only, as above).
  "viewer.focus-landmark-next",
  "viewer.focus-landmark-prev",
  // ⌥⇧⌘N opens the focused tile's + New tab menu (tiles on only, as above).
  "viewer.new-tile-tab",
  // ⌥⌘\ opens the nav's selected file to the side (tiles on only, as above).
  "viewer.open-to-the-side",
];

/** How the intercept gates a chord and runs what it matches. A window that hosts its own
 *  terminal passes its own; pass a stable object, as the listener re-registers when it changes. */
export interface WorkspaceCycleInterceptDeps {
  gate(): DispatchGateState;
  run(action: ShortcutAction): void;
}

/** `main`'s: its stores' gate, and the action's own `run`. */
const MAIN_DEPS: WorkspaceCycleInterceptDeps = {
  gate: () => {
    const teamKey = getActiveTeamKey();
    return {
      hasTeam: teamKey !== NO_TEAM_SENTINEL,
      hasActiveWorkspace: focusedWorkspaceOf(getViewerState(), teamKey) !== null,
      tilesOnScreen: tilesOnScreen(),
      settingsPanelOpen: useUiStore.getState().settingsPanelOpen,
      rowPopupFocused: isRowPopupFocused(),
    };
  },
  run: (action) => action.run(),
};

export function useWorkspaceCycleIntercept(
  repoPath: string | null,
  deps: WorkspaceCycleInterceptDeps = MAIN_DEPS,
): void {
  useEffect(() => {
    if (repoPath === null) return;

    const handler = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      // Ctrl+[ is Escape for terminal programs; user overrides must preserve it too.
      if (isTerminalBracketKey(event)) return;
      // Only intercept inside this repo's terminal host, or a terminal's tile: the window's
      // tiles show the team on screen, whose repo this is.
      const target = event.target as Element | null;
      if (!(target instanceof Element) || !inTerminalArea(target)) return;
      const host = target.closest(CLI_HOST_SELECTOR);
      if (host && host.getAttribute("data-repo-path") !== repoPath) return;

      const gate = deps.gate();
      const bindings = resolveBindings(useShortcutsStore.getState().shortcuts);
      for (const id of PTY_INTERCEPTED_ACTION_IDS) {
        const action = SHORTCUT_ACTIONS.find((a) => a.id === id);
        if (!action || editorOwnsShortcut(id, event.target)) continue;
        // A key that can't act here still keeps the chord from the shell, and says why.
        const reason = unavailableHere(action, gate);
        if (!reason && !isDispatchable(action, gate)) continue;
        const keystroke = bindings.get(id)?.terminalKeystroke;
        // ⌘ only on macOS: a Control chord from the terminal is shell input.
        if (keystroke && matchesKeystroke(event, keystroke, { macCmdOnly: true })) {
          event.preventDefault();
          event.stopPropagation();
          if (reason) toast(reason, { id: `unavailable:${action.id}` });
          else deps.run(action);
          return;
        }
      }
    };

    document.addEventListener("keydown", handler, { capture: true });
    return () => document.removeEventListener("keydown", handler, { capture: true });
  }, [repoPath, deps]);
}
