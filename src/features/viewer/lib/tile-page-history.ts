// SPDX-License-Identifier: MIT
/**
 * The pages a docs tab has shown, so ‹ › step through them. Each tab keeps its own stack of file
 * paths and where it stands in it, by tile key. A link from one docs page to another pushes (the
 * pages ahead of a step back are dropped); a step moves along the stack. The tab changes key with
 * each page (`openFileInTiles` with `replace`), so the stack moves to the new key with it.
 * Window-local tab state, forgotten when the tab closes (`forgetFileTileState`), like
 * `tile-preview.ts`.
 */

type History = { pages: readonly string[]; at: number };

let histories: ReadonlyMap<string, History> = new Map();
const listeners = new Set<() => void>();

function write(key: string, next: History | null): void {
  const map = new Map(histories);
  if (next) map.set(key, next);
  else map.delete(key);
  histories = map;
  for (const listener of [...listeners]) listener();
}

/** Calls `onChange` when any tab's history changes; returns the stop. A page kept alive in a
 *  hidden tab hears its history move and redraws its ‹ ›. */
export function subscribePageHistory(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** Whether `key`'s tab has a page to step back or forward to. */
export function pageHistoryState(key: string): { canBack: boolean; canForward: boolean } {
  const history = histories.get(key);
  return {
    canBack: !!history && history.at > 0,
    canForward: !!history && history.at < history.pages.length - 1,
  };
}

/** Notes that `key`'s tab went from page `from` to page `to`, dropping the pages ahead. */
export function pushPageHistory(key: string, from: string, to: string): void {
  const history = histories.get(key) ?? { pages: [from], at: 0 };
  write(key, { pages: [...history.pages.slice(0, history.at + 1), to], at: history.at + 1 });
}

/** Steps `key`'s tab by `delta` (-1 back, 1 forward) and says the page it lands on, or null at
 *  either end. */
export function stepPageHistory(key: string, delta: -1 | 1): string | null {
  const history = histories.get(key);
  const at = history ? history.at + delta : -1;
  if (!history || at < 0 || at >= history.pages.length) return null;
  write(key, { ...history, at });
  return history.pages[at];
}

/** Hands `from`'s history to `to`: the tab's key changed with its page. */
export function movePageHistory(from: string, to: string): void {
  const history = histories.get(from);
  if (!history || from === to) return;
  write(from, null);
  write(to, history);
}

/** Forgets `key`'s history: its tab closed. */
export function forgetPageHistory(key: string): void {
  if (histories.has(key)) write(key, null);
}

/** Forgets every history, so a test starts clean. */
export function resetPageHistoryForTests(): void {
  histories = new Map();
}
