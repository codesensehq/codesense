// SPDX-License-Identifier: MIT
/**
 * Whether a view tile failed or stopped updating, from its viewer's reports: a load problem
 * (`onDocProblem` with kind "load") fails it until it loads again; the live hub's stale report
 * (`onDocStale`, with the time the view stopped getting its data, then null once it has read that
 * data again) stops it, shown only while it is on screen and still stale after a grace, so a view
 * that catches up never flickers. Reload clears the problem
 * and bumps `attempt`, which the tile keys its frame on.
 */
import { useCallback, useEffect, useState } from "react";

import type { DocProblem } from "@/features/dashboard/components/html-viewer";

import type { ViewProblem } from "./tile-problems";

/** How long a view stays stale on screen before it says so. */
export const STALE_GRACE_MS = 5_000;

export interface ViewProblemControl {
  problem: ViewProblem | null;
  attempt: number;
  onDocProblem(problem: DocProblem): void;
  onDocLoaded(): void;
  onDocStale(sinceMs: number | null): void;
  reload(): void;
}

export function useViewProblem(visible: boolean): ViewProblemControl {
  const [failed, setFailed] = useState<string | null>(null);
  const [staleSince, setStaleSince] = useState<number | null>(null);
  // The stale time whose grace ran out while the view was on screen.
  const [graceOver, setGraceOver] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (staleSince === null || !visible) return;
    const timer = setTimeout(() => setGraceOver(staleSince), STALE_GRACE_MS);
    return () => {
      clearTimeout(timer);
      setGraceOver(null);
    };
  }, [staleSince, visible]);

  const onDocProblem = useCallback((problem: DocProblem) => {
    if (problem.kind === "load") setFailed(problem.message);
  }, []);
  const onDocLoaded = useCallback(() => setFailed(null), []);
  const onDocStale = useCallback((sinceMs: number | null) => setStaleSince(sinceMs), []);
  const reload = useCallback(() => {
    setFailed(null);
    setStaleSince(null);
    setAttempt((n) => n + 1);
  }, []);

  const problem: ViewProblem | null =
    failed !== null
      ? { kind: "failed", message: failed }
      : staleSince !== null && graceOver === staleSince
        ? { kind: "stale", sinceMs: staleSince }
        : null;
  return { problem, attempt, onDocProblem, onDocLoaded, onDocStale, reload };
}
