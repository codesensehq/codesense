// SPDX-License-Identifier: MIT
/**
 * The status ring an agent's face wears, on its chat tab and on its agents list row alike, from
 * the status mark both read (the session's projected `effectiveStatus`): green with a slight
 * pulse while it works (the only one that moves), steady yellow when it needs you, steady green
 * when it is ready, red when it failed, grey when it stopped, and none while stalled, idle or
 * unknown, whose mark says so instead.
 */
import type { StatusMarkKind } from "@/shared/lib/status-mark";

export type TabRing = "working" | "needs" | "ready" | "failed" | "stopped";

/** Each mark's ring: a table over every mark, as `MARK_TONE` is, so a ring reads the mark and
 *  says no needs-you predicate of its own. */
const RING_OF_MARK: Readonly<Record<StatusMarkKind, TabRing | null>> = {
  thinking: "working",
  tool: "working",
  question: "needs",
  permission: "needs",
  blocked: "needs",
  stalled: null,
  ready: "ready",
  crashed: "failed",
  error: "failed",
  ended: "stopped",
  unknown: null,
  offline: null,
};

export function tabRingOf(mark: StatusMarkKind | null | undefined): TabRing | null {
  return mark ? RING_OF_MARK[mark] : null;
}

/** The rings the needs-you set alone decides: a mark never draws them by itself. */
const SET_RINGS: ReadonlySet<TabRing> = new Set(["needs"]);

/** A tab's ring: its mark's, but yellow exactly when the needs-you set holds an item from it
 *  (`needs`), the read its tab's needs flag takes, so the face's ring and the flag never disagree:
 *  a merge card rings a working agent, and a mark that says it waits rings nothing until the set
 *  holds its item. */
export function tabRingWith(
  mark: StatusMarkKind | null | undefined,
  needs: boolean,
): TabRing | null {
  if (needs) return "needs";
  const ring = tabRingOf(mark);
  return ring && SET_RINGS.has(ring) ? null : ring;
}

/** Rings that a lead keeps over its launched agents' waiting: its own wait, and its failure. */
const OWN_RING_HOLDS: Readonly<Record<TabRing, boolean>> = {
  working: false,
  needs: true,
  ready: false,
  failed: true,
  stopped: false,
};

/** A lead's ring when an agent it launched waits on the person: that wait's ring, unless its own
 *  says more (it waits itself, or it failed). */
export function ringWithRollUp(own: TabRing | null, waitingBelow: boolean): TabRing | null {
  return waitingBelow && !(own && OWN_RING_HOLDS[own]) ? RING_OF_MARK.question : own;
}
