// SPDX-License-Identifier: MIT
import { useCallback, useEffect } from "react";
import { create } from "zustand";

/**
 * Lines of output each terminal tab's display took while it was parked (a chat covering the
 * tab), by tab `sessionId`. The tab's pane reports it from the terminal manager; the caption
 * reads it. Not persisted.
 */
export const useHeldOutputStore = create<{ bySession: Record<string, number | undefined> }>(() => ({
  bySession: {},
}));

function setHeld(sessionId: string, lines: number): void {
  useHeldOutputStore.setState((s) => {
    if ((s.bySession[sessionId] ?? 0) === lines) return s;
    return { bySession: { ...s.bySession, [sessionId]: lines > 0 ? lines : undefined } };
  });
}

/** Lines held back for `sessionId`'s display, 0 when none. */
export function useHeldLines(sessionId: string): number {
  return useHeldOutputStore((s) => s.bySession[sessionId] ?? 0);
}

/**
 * The callback a tab's terminal slot reports its held-line count to. It clears the tab's count
 * when the pane goes, so a closed tab leaves nothing behind.
 */
export function useHeldLinesReporter(sessionId: string): (lines: number) => void {
  useEffect(() => () => setHeld(sessionId, 0), [sessionId]);
  return useCallback((lines: number) => setHeld(sessionId, lines), [sessionId]);
}

/**
 * For each terminal tab shown again after held output, by tab `sessionId`: the slot's way to
 * scroll to the first line that came in while it was covered, until the person types or scrolls.
 * The agent tile's caught-up pill reads it. Not persisted.
 */
const useFirstNewLineStore = create<{ bySession: Record<string, (() => void) | undefined> }>(
  () => ({ bySession: {} }),
);

function setFirstNewLine(sessionId: string, show: (() => void) | null): void {
  useFirstNewLineStore.setState((s) =>
    (s.bySession[sessionId] ?? null) === show
      ? s
      : { bySession: { ...s.bySession, [sessionId]: show ?? undefined } },
  );
}

/** Scrolls `sessionId`'s terminal to the first line held while it was covered; null when none. */
export function useFirstNewLine(sessionId: string): (() => void) | null {
  return useFirstNewLineStore((s) => s.bySession[sessionId] ?? null);
}

/** The callback a tab's terminal slot offers its first new line to (`onCaughtUp`), for a pane
 *  that offers it (`on`: an agent tile's); none otherwise. It clears the tab's offer when the
 *  pane goes. */
export function useFirstNewLineReporter(
  sessionId: string,
  on: boolean,
): ((show: (() => void) | null) => void) | undefined {
  useEffect(() => (on ? () => setFirstNewLine(sessionId, null) : undefined), [sessionId, on]);
  const report = useCallback(
    (show: (() => void) | null) => setFirstNewLine(sessionId, show),
    [sessionId],
  );
  return on ? report : undefined;
}
