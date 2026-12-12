// SPDX-License-Identifier: MIT
import { useEffect } from "react";

import { isRowPopupFocused } from "@/shared/lib/focus-utils";
import { handleShortcutKeydown } from "@/shared/hooks/handle-shortcut-keydown";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";
import { useUiStore } from "@/shared/stores/ui-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { focusedWorkspaceOf } from "@/shared/hooks/use-active-workspace-context";
import { tilesOnScreen } from "@/features/viewer/lib/tile-key-actions";
import { NO_TEAM_SENTINEL, useActiveTeamKey } from "@/shared/lib/team-key";

/**
 * `main`'s keyboard handler (the keydown body is `handleShortcutKeydown`, which a satellite
 * shares through `satellite-shortcuts.ts`), driven by the shortcut action registry +
 * user overrides from `useShortcutsStore`. Replaces the per-shortcut
 * inline Cmd-plus-key branches that used to live in
 * `App.tsx` and `RepoViewerView`.
 *
 * Mount ONCE at the app root. A workspace-scoped action (`scope:
 * "workspace"`) is skipped entirely when no workspace is focused in the
 * active team and no tile group is on screen. The handler does not match, does not `preventDefault`, and the event falls
 * through to whatever would normally handle it (browser / OS). This is the
 * "suppress entirely" behavior: eating a key that couldn't do anything
 * meaningful is worse than leaving it alone.
 *
 * On the Settings tab (a viewer tab; the rest of the team view stays on
 * screen around it) the gate dispatches the team actions outside
 * `SETTINGS_TAB_BLOCKED` and the terminal-section workspace actions in
 * `SETTINGS_TAB_WORKSPACE_ALLOWED`; the document-only ones stay skipped.
 * With focus in an Agents row popup only `ROW_POPUP_ALLOWED` dispatches: the global
 * actions that open on top of it, and ⌘\ (the CLI toggle). Global actions (⌘,,
 * switch-org, etc.) dispatch on the Settings tab too; in a row popup only those in
 * `ROW_POPUP_ALLOWED` do. See `isDispatchable`, which the native menu shares.
 *
 * Bubble phase (not capture) so that in-tree handlers that call
 * `stopPropagation()` — notably the Settings capture field while
 * rebinding — can legitimately claim a key before the global
 * dispatcher sees it. Editors (Monaco / xterm) get the same escape
 * hatch for their own shortcuts.
 *
 * IME composition is suppressed: keydowns fired during a CJK /
 * dead-key composition carry `isComposing=true` and should never
 * trigger app shortcuts.
 *
 * A key a focused text editor (CodeMirror, Tiptap/ProseMirror, any
 * contenteditable) already handled — it called `preventDefault()` — is
 * the editor's: ⌘I in a note is italic, not also the inbox toggle.
 */
export function useShortcutHandler(): void {
  const shortcuts = useShortcutsStore((s) => s.shortcuts);
  // Workspace-scoped actions need a workspace focused in the active team, read the way the
  // native menu reads it. Presence only, selected as booleans: the handler never reads workspace fields, so swapping the
  // focused workspace for another re-renders nothing and re-subscribes nothing.
  const teamKey = useActiveTeamKey();
  const hasActiveWorkspace = useViewerStore((s) => focusedWorkspaceOf(s, teamKey) !== null);
  // `team`-scoped actions (tray nav) fire whenever a team is open, even with no focused
  // workspace (the empty/minimized-roster state).
  const hasTeam = teamKey !== NO_TEAM_SENTINEL;
  const settingsPanelOpen = useUiStore((s) => s.settingsPanelOpen);

  useEffect(() => {
    const handler = (e: KeyboardEvent) =>
      handleShortcutKeydown(e, {
        shortcuts,
        // Shared dispatchability gate: a key blocked here matches what the native
        // menu blocks — see `isDispatchable`. Where focus is is read as the key fires.
        gate: () => ({
          settingsPanelOpen,
          hasActiveWorkspace,
          tilesOnScreen: tilesOnScreen(),
          hasTeam,
          rowPopupFocused: isRowPopupFocused(),
        }),
        run: (action) => action.run(),
      });
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [shortcuts, hasActiveWorkspace, hasTeam, settingsPanelOpen]);
}

export { matchShortcut } from "@/shared/hooks/handle-shortcut-keydown";
