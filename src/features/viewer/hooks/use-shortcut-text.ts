// SPDX-License-Identifier: MIT
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

/** An action's key as this platform shows it, following a rebind; "" for none, or for a stale
 *  saved binding that no longer parses. */
export function useShortcutText(actionId: string): string {
  const binding = useEffectiveShortcut(actionId);
  try {
    return formatKeystrokeDisplay(binding);
  } catch {
    return "";
  }
}

/** The jump key for position `n` (1-based): `Cmd+N` on a Mac, `Ctrl+N` elsewhere, unless rebound. */
export function useJumpKeyText(n: number): string {
  return useShortcutText(`viewer.jump-workspace-${n}`);
}
