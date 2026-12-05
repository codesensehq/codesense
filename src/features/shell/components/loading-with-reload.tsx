// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";

/** How long a pane may load before it offers a Reload. */
export const LOADING_RELOAD_AFTER_MS = 10_000;

/** A pane's loading note. Past `after` ms it says so and offers a Reload, so a read that never
 *  resolves is never a dead end. */
export function LoadingWithReload({
  onReload,
  after = LOADING_RELOAD_AFTER_MS,
  quiet = false,
}: {
  onReload: () => void;
  after?: number;
  /** Says nothing until the wait is long: the caller's frame already shows it loading. */
  quiet?: boolean;
}) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), after);
    return () => window.clearTimeout(timer);
  }, [after]);
  if (quiet && !slow) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground"
    >
      {slow ? "This is taking longer than expected." : "Loading…"}
      {slow && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="text-foreground"
          onClick={() => {
            setSlow(false);
            onReload();
          }}
        >
          <RotateCw aria-hidden="true" />
          Reload
        </Button>
      )}
    </div>
  );
}
