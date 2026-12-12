// SPDX-License-Identifier: MIT
/**
 * The keydown body every window runs: `main` through `useShortcutHandler`, a satellite through
 * `useSatelliteShortcutHandler`. Each passes its own gate and its own way to run a match, so the
 * matching (bindings, terminal chords, editor ownership, the dispatch gate) is one code path.
 * A satellite imports this module, never `use-shortcut-handler.ts` (a `skip` boot row).
 */
import { toast } from "sonner";

import { matchesKeystroke, namesCtrl, parseKeystroke } from "@/shared/lib/shortcuts/keystroke";
import { isTerminalBracketKey } from "@/shared/lib/shortcuts/terminal-chord";
import {
  allShortcutActions,
  resolveBindings,
  type ShortcutAction,
} from "@/shared/lib/shortcuts/registry";
import {
  isDispatchable,
  unavailableHere,
  type DispatchGateState,
} from "@/shared/lib/shortcuts/is-dispatchable";
import { focusedTabTileOf, tilesOnScreen } from "@/features/viewer/lib/tile-key-actions";
import { getActiveWorkspaceContext } from "@/shared/hooks/use-active-workspace-context";
import { NO_TEAM_SENTINEL } from "@/shared/lib/team-key";
import { useUiStore } from "@/shared/stores/ui-store";
import {
  isTextEditorTarget,
  editorOwnsShortcut,
  getActivePaneType,
  isTerminalFocused,
  isRowPopupFocused,
} from "@/shared/lib/focus-utils";

export interface ShortcutKeydownContext {
  /** The user's overrides (`useShortcutsStore`). */
  shortcuts: Record<string, string>;
  /** The window's dispatch gate, read as the key fires. */
  gate: () => DispatchGateState;
  /** Whether this window takes a matched action; unset, it takes every match. A key it does not
   *  take is left alone, default included. */
  claims?: (action: ShortcutAction) => boolean;
  /** Runs a matched action: `main` runs it, a satellite dispatches it by the forward rule. */
  run: (action: ShortcutAction) => void;
}

/** This window's dispatch gate, read as a key or menu item fires: every key path, the native
 *  menu and a frame's forwarded key read the same one. Tile groups on screen are read only with
 *  no workspace focused, the one case the gate asks about them. */
export function windowDispatchGate(): DispatchGateState {
  const { teamKey, workspace } = getActiveWorkspaceContext();
  const hasActiveWorkspace = workspace !== null;
  return {
    settingsPanelOpen: useUiStore.getState().settingsPanelOpen,
    hasActiveWorkspace,
    tilesOnScreen: !hasActiveWorkspace && tilesOnScreen(),
    hasTeam: teamKey !== NO_TEAM_SENTINEL,
    rowPopupFocused: isRowPopupFocused(),
  };
}

/** Says why `action` can't act where focus is: one toast per action, whichever path asked. */
export function sayUnavailable(action: ShortcutAction, reason: string): void {
  toast(reason, { id: `unavailable:${action.id}` });
}

/** Matches `e` against the registry and, on a match, prevents its default and runs it. */
export function handleShortcutKeydown(e: KeyboardEvent, ctx: ShortcutKeydownContext): void {
  if (e.isComposing) return;
  if (isTerminalBracketKey(e) && e.target instanceof Element && e.target.closest(".xterm")) return;
  if (e.defaultPrevented && isTextEditorTarget(e.target)) return;
  // Read once a chord matches: most keys are typing.
  let read: DispatchGateState | undefined;
  const gate = () => (read ??= ctx.gate());
  const action = matchShortcut(e, ctx.shortcuts, gate);
  if (!action || (ctx.claims && !ctx.claims(action))) return;
  e.preventDefault();
  // A key that can't act where focus is says why rather than nothing.
  const reason = unavailableHere(action, gate());
  if (reason) return sayUnavailable(action, reason);
  ctx.run(action);
}

/** Match a key using the current bindings and the same UI gate for host and frame keys. */
export function matchShortcut(
  e: KeyboardEvent,
  shortcuts: Record<string, string>,
  /** The window's gate, or a way to read it once a chord matches. */
  gateOf: DispatchGateState | (() => DispatchGateState),
  editorTarget = isTextEditorTarget(e.target),
  textFieldTarget = false,
) {
  if (e.isComposing) return;
  const bindings = resolveBindings(shortcuts);
  const terminal = isTerminalFocused();
  const textField =
    editorTarget ||
    textFieldTarget ||
    (e.target instanceof Element && e.target.closest("input, textarea, select") !== null);
  // In a terminal an action answers to its terminal chord, which keeps shell keys free.
  const keystrokeOf = (action: ShortcutAction) => {
    const binding = bindings.get(action.id);
    return terminal ? binding?.terminalKeystroke : binding?.keystroke;
  };
  // A ⌃⌘ chord is tried first: a plain ⌘ binding also matches an event with ⌃ held.
  const ctrlFirst: ShortcutAction[] = [];
  const rest: ShortcutAction[] = [];
  for (const action of allShortcutActions()) {
    const keystroke = keystrokeOf(action);
    (keystroke && namesCtrl(keystroke) ? ctrlFirst : rest).push(action);
  }
  for (const action of [...ctrlFirst, ...rest]) {
    const keystroke = keystrokeOf(action);
    if (!keystroke) continue;
    // A dashboard command leaves a terminal only on a ⌘ chord, the same rule as
    // `macCmdOnly`: plain, ⌃, ⌥, function-key and Esc keys reach the PTY. In a text
    // field its ⌥ and unmodified chords type characters, so only ⌘ chords fire.
    const commandNeedsCmd = !!action.command && (terminal || textField);
    if (commandNeedsCmd && !parseKeystroke(keystroke).cmdOrCtrl) continue;

    // Editor bracket keys keep their indent/outdent behavior even when the editor did
    // not consume the event itself.
    if (editorOwnsShortcut(action.id, e.target, editorTarget)) continue;
    // A frame's focused field is invisible to the split action's host-DOM check.
    if (action.id === "viewer.split-terminal" && (editorTarget || textFieldTarget)) continue;
    // The viewer owns shifted brackets outside the terminal; its own listener may
    // run before or after this one. Named terminal menu actions stay available. A focused
    // tile's own tabs are the exception: the registry steps them, the viewer's listener has none.
    if (
      (action.id === "viewer.cycle-terminal-tab-next" ||
        action.id === "viewer.cycle-terminal-tab-prev") &&
      (e.defaultPrevented || getActivePaneType() !== "terminal") &&
      !focusedTabTileOf()
    )
      continue;
    const macCmdOnly = action.macCmdOnly || (!!action.command && terminal);
    if (!matchesKeystroke(e, keystroke, { macCmdOnly })) continue;
    // The gate last: a dashboard command's scope check reads frames and the layout. An action
    // that says why it can't act here is still the key's match, so the key says so.
    const gate = typeof gateOf === "function" ? gateOf() : gateOf;
    if (!isDispatchable(action, gate) && !unavailableHere(action, gate)) continue;

    return action;
  }
}
