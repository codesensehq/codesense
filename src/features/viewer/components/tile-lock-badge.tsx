// SPDX-License-Identifier: MIT
/**
 * The badge a locked tile group's header shows: a lock, with a tip saying what the lock keeps.
 * Only a person locks a group (⋯ Lock group), so the badge is never the app's own restriction.
 */
import { Lock } from "lucide-react";

export const LOCK_TIP = "Locked: it doesn't close, move or rename. Unlock it from ⋯.";

export function TileLockBadge() {
  return (
    <span
      data-tile-lock-badge=""
      role="img"
      title={LOCK_TIP}
      aria-label={LOCK_TIP}
      className="flex size-5 shrink-0 items-center justify-center text-muted-foreground"
    >
      <Lock className="size-3" aria-hidden="true" />
    </span>
  );
}
