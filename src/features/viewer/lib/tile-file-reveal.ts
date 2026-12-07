// SPDX-License-Identifier: MIT
/**
 * Where an agent asked a file tile to open (`tile_open` with `at`): a line, or a Markdown heading.
 * The request waits here by tile key until the tile's body is on screen and takes it, so an open
 * that lands before the body has mounted still scrolls. Window-local state: it is not in the
 * group file and is not a kit op.
 */
import { useSyncExternalStore } from "react";

import { parseSheetCellRef } from "./sheet-address";

/** What `at` names: a 1-based line, a heading's text, a PDF's 1-based page, or a cell of an Excel
 *  file (`address` is its normalized "C5"). */
export type RevealTarget =
  | { line: number }
  | { heading: string }
  | { page: number }
  | { cell: { sheet: string; address: string } };

const pending = new Map<string, { target: RevealTarget; id: number }>();
const listeners = new Set<() => void>();
let nextId = 0;

const notify = () => {
  for (const listener of [...listeners]) listener();
};
const subscribe = (onChange: () => void) => {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
};

/** Reads an agent's `at`: `Sheet2!C5` (or `'My sheet'!C5`) is a cell of an Excel file, `page=N` is a PDF's page, digits (optionally `L`-prefixed, or `line=`)
 *  are a line, anything else is a heading (a leading `#` run is dropped). Null for an empty `at`. */
export function parseReveal(at: string): RevealTarget | null {
  const text = at.trim();
  if (!text) return null;
  const page = /^page=(\d+)$/i.exec(text);
  if (page) return { page: Math.max(1, Number(page[1])) };
  const cell = parseSheetCellRef(text);
  if (cell) return { cell };
  const line = /^(?:line=|L)?(\d+)(?::\d+)?$/i.exec(text);
  if (line) return { line: Math.max(1, Number(line[1])) };
  const heading = text.replace(/^#+\s*/, "").trim();
  return heading ? { heading } : null;
}

/** Asks the file tile `key` to scroll to `target` once its body shows. */
export function requestReveal(key: string, target: RevealTarget): void {
  pending.set(key, { target, id: (nextId += 1) });
  notify();
}

/** The request waiting for `key`, with an id that changes for each new one. */
export function useRevealRequest(key: string): { target: RevealTarget; id: number } | null {
  return useSyncExternalStore(subscribe, () => pending.get(key) ?? null);
}

/** Marks request `id` of `key` taken, unless a newer one replaced it. */
export function takeReveal(key: string, id: number): void {
  if (pending.get(key)?.id !== id) return;
  pending.delete(key);
  notify();
}

export function resetTileRevealsForTests(): void {
  pending.clear();
  notify();
}
