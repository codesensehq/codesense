// SPDX-License-Identifier: MIT
/**
 * A menu move's hint on the status line: "Moved notes.md to a new tile, right". It is posted as
 * the line keyed `hint`, which shows only under a hold, so the line is held while the hint is
 * live and released after `STATUS_LINE_MS`; the status line announces it once in its polite
 * region. A drag holds the line and posts its own hints the same way: a hold this did not take,
 * or a hint posted after this one, is left to whoever owns it.
 */
import {
  clearStatusLine,
  getStatusLineState,
  holdStatusLine,
  postStatusLine,
  releaseStatusLine,
  STATUS_LINE_HINT_KEY,
  STATUS_LINE_MS,
} from "@/shared/stores/status-line-store";

/** The hint this posted last, while it may still show. */
let live: { id: number; timer: ReturnType<typeof setTimeout>; held: boolean } | null = null;

/** Shows `text` as the status line's hint for `STATUS_LINE_MS`, under a hold, announced once. */
export function postMoveHint(text: string): void {
  // A second move's hint replaces the first, which keeps the hold it took.
  if (live) clearTimeout(live.timer);
  const held = live?.held ?? false;
  const id = postStatusLine({ key: STATUS_LINE_HINT_KEY, kind: "info", text });
  const holds = !held && !getStatusLineState().held;
  if (holds) holdStatusLine();
  const mine = { id, held: held || holds, timer: setTimeout(() => end(mine), STATUS_LINE_MS) };
  live = mine;
}

function end(mine: NonNullable<typeof live>): void {
  if (live !== mine) return;
  live = null;
  // A newer hint is its poster's, and so is the hold under it.
  if (getStatusLineState().line?.id !== mine.id) return;
  clearStatusLine(STATUS_LINE_HINT_KEY);
  if (mine.held) releaseStatusLine();
}

/** Forgets the live hint, for tests. */
export function resetMoveHintForTests(): void {
  if (live) clearTimeout(live.timer);
  live = null;
}
