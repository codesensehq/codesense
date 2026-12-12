// SPDX-License-Identifier: MIT
import { useEffect } from "react";

import { handleShortcutKeydown, windowDispatchGate } from "@/shared/hooks/handle-shortcut-keydown";
import { useShortcutsStore } from "@/shared/stores/shortcuts-store";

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

  useEffect(() => {
    const handler = (e: KeyboardEvent) =>
      handleShortcutKeydown(e, {
        shortcuts,
        // Shared dispatchability gate, read as the key fires: a key blocked here matches what
        // the native menu blocks — see `isDispatchable`.
        gate: windowDispatchGate,
        run: (action) => action.run(),
      });
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [shortcuts]);
}

export { matchShortcut } from "@/shared/hooks/handle-shortcut-keydown";
