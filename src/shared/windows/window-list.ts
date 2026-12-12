// SPDX-License-Identifier: MIT
/**
 * Every ready window with its number, as the registry sends it: Rust emits
 * `window:list-changed` (the `window_list` shape) to every window on an add, a remove and a
 * pending window turning ready. "Window ‹n›" is the row's `number`, the registry's stable
 * `WindowEntry.number`; the row's place in the list is not the number.
 *
 * The list is seeded by `window_list` on the first read and replaced by each event the
 * window-level listener hears.
 */
import { useEffect } from "react";

import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { windowList, type WindowRow } from "@/tauri/commands";

import { listenScoped } from "./listen-scoped";
import { windowNumberOf as sliceNumberOf } from "./owner-map";

/** The event every window hears when the window list changes. */
const LIST_CHANGED_EVENT = "window:list-changed";

let rows: readonly WindowRow[] | null = null;
let seeding: Promise<void> | null = null;

/** Replaces the list with `next`. */
export function applyWindowList(next: readonly WindowRow[]): void {
  rows = next;
}

function seed(): Promise<void> {
  seeding ??= windowList()
    .then((read) => {
      rows ??= read;
    })
    .catch(() => undefined);
  return seeding;
}

/** The number of the window `label`, or null when no list or slice names it. */
export async function windowNumberOf(label: string): Promise<number | null> {
  if (rows === null) await seed();
  const row = rows?.find((r) => r.label === label);
  return row ? row.number : sliceNumberOf(label);
}

/** Forgets the list, for tests. */
export function resetWindowListForTests(): void {
  rows = null;
  seeding = null;
}

/** Listens for `window:list-changed` in this window while mounted. */
export function useWindowListListener(): void {
  // The `cancelled` flag keeps a StrictMode double mount from leaking a second listener.
  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    listenScoped<WindowRow[]>(LIST_CHANGED_EVENT, "every-window", (event) =>
      applyWindowList(event.payload),
    )
      .then((fn) => {
        if (cancelled) safeUnlisten(fn);
        else unlisten = fn;
      })
      .catch((err: unknown) => {
        logger.warn("windows", `${LIST_CHANGED_EVENT} listen failed — ${String(err)}`);
      });
    return () => {
      cancelled = true;
      if (unlisten) safeUnlisten(unlisten);
    };
  }, []);
}
