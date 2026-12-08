// SPDX-License-Identifier: MIT
/**
 * The line under a file tile's body after an outside change reloaded it in place: "Reloaded ·
 * changed outside CodeSense · just now", or "Updated by ‹name› · just now" when the writer is
 * known. It is one compact line with a hover title saying what happened, and it goes after 10 s.
 * The tile's body also flashes for 3 s (`useFlash`), so the change is seen where it happened. A
 * tile with unsaved edits shows the conflict bar instead, so this stays quiet while the tile is
 * dirty. It shows only for a change the watcher saw after the tile mounted, which the body reloads
 * on, so it never claims a reload that didn't happen.
 */
import { useEffect, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { OUTSIDE_WRITER, useOutsideUpdate } from "@/shared/tiling/file-save-state";

import { agoLabel, useOutsideChangeWatcher } from "../lib/use-outside-change";

/** How long a reloaded body stays highlighted. */
export const FLASH_MS = 3000;

/** How long the footer stays after a reload. */
export const FOOTER_MS = 10_000;

/** The time left of the `ms` after the stamp `at`, from now (never more than `ms`). */
const leftOf = (at: number | undefined, ms: number) =>
  at === undefined ? 0 : Math.min(ms, ms - (Date.now() - at));

/** True for `ms` after the stamp `at` moves; a tile that mounts on an older stamp starts it off. */
function useWindow(at: number | undefined, ms: number): boolean {
  const [on, setOn] = useState(() => leftOf(at, ms) > 0);
  useEffect(() => {
    const left = leftOf(at, ms);
    setOn(left > 0);
    if (left <= 0) return;
    const t = setTimeout(() => setOn(false), left);
    return () => clearTimeout(t);
  }, [at, ms]);
  return on;
}

const RELOAD_TITLE = "This file changed on disk, so the tile reloaded to show the new content.";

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
  const flash = useWindow(update?.at, FLASH_MS);
  const footer = useWindow(update?.at, FOOTER_MS);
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
      {update && footer && !dirty && (
        <div
          data-testid="file-tile-updated"
          title={RELOAD_TITLE}
          className="flex-shrink-0 truncate border-t border-[var(--border)] px-2 py-0.5 text-[11px] leading-4 text-muted-foreground"
        >
          {update.name === OUTSIDE_WRITER
            ? `Reloaded · changed ${OUTSIDE_WRITER}`
            : `Updated by ${update.name}`}{" "}
          · {agoLabel(update.at, now)}
        </div>
      )}
    </div>
  );
}
