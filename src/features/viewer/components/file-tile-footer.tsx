// SPDX-License-Identifier: MIT
/**
 * The line under a file tile's body after an outside change reloaded it in place: "Updated by
 * ‹name› · just now". The tile's body also flashes for 3 s (`useFlash`), so the change is seen
 * where it happened. A tile with unsaved edits shows the conflict bar instead, so this stays
 * quiet while the tile is dirty.
 */
import { useEffect, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { useOutsideUpdate } from "@/shared/tiling/file-save-state";

import { agoLabel, useOutsideChangeWatcher } from "../lib/use-outside-change";

/** How long a reloaded body stays highlighted. */
export const FLASH_MS = 3000;

/** True for `FLASH_MS` after the stamp `at` moves. */
function useFlash(at: number | undefined): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (at === undefined) return;
    setOn(true);
    const t = setTimeout(() => setOn(false), FLASH_MS);
    return () => clearTimeout(t);
  }, [at]);
  return on;
}

/** `children` with the outside-change flash and footer of the file at `path`. A clean file's reload
 *  is the body's own; this only says it happened. */
export function FileTileFooter({
  path,
  dirty = false,
  children,
}: {
  path: string;
  dirty?: boolean;
  children: ReactNode;
}) {
  useOutsideChangeWatcher(path);
  const update = useOutsideUpdate(path);
  const flash = useFlash(update?.at);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!update) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [update]);
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <div
        data-outside-flash={flash && !dirty ? "" : undefined}
        className={cn(
          "relative min-h-0 flex-1 transition-colors duration-500",
          flash && !dirty && "bg-primary/5 ring-1 ring-inset ring-primary/40",
        )}
      >
        {children}
      </div>
      {update && !dirty && (
        <div
          data-testid="file-tile-updated"
          className="flex-shrink-0 border-t border-[var(--border)] px-2.5 py-1 text-xs text-muted-foreground"
        >
          Updated by {update.name} · {agoLabel(update.at, now)}
        </div>
      )}
    </div>
  );
}
