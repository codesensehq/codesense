// SPDX-License-Identifier: MIT
/**
 * The one needs-you set as the host publishes it (`needsYou`, every team; `live_hub/needs_you.rs`),
 * read by session. One watch serves every reader in the window and ends with the last one. A
 * reader takes its own session's kind and question, so a change about another session redraws
 * nothing there.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { liveHub, type HubRow } from "@/features/dashboard/lib/live-hub";

/** Why an item waits on the person, as the set names it. */
export type NeedsYouItemKind =
  | "question"
  | "permission"
  | "merge"
  | "capped"
  | "failed"
  | "attention"
  | "blocked";

export interface NeedsYouItem {
  id: string;
  kind: NeedsYouItemKind;
  /** The session it is about: a card's sender, or the agent itself. */
  session: string;
  /** An open question's text. */
  question?: string;
}

const KINDS: ReadonlySet<string> = new Set([
  "question",
  "permission",
  "merge",
  "capped",
  "failed",
  "attention",
  "blocked",
]);

const openItemsStore = create<{ items: readonly NeedsYouItem[] }>(() => ({ items: [] }));

/** The set's rows as items: a row with no session or an unknown kind is none. */
export function needsYouItemsOf(rows: readonly HubRow[]): NeedsYouItem[] {
  return rows.flatMap((row) =>
    typeof row.session === "string" && typeof row.kind === "string" && KINDS.has(row.kind)
      ? [
          {
            id: String(row.id),
            kind: row.kind as NeedsYouItemKind,
            session: row.session,
            question: typeof row.question === "string" ? row.question : undefined,
          },
        ]
      : [],
  );
}

let readers = 0;
let stop: (() => void) | null = null;

/** Reads the set while something holds it; the last release forgets it, so nothing acts on a
 *  stale set. */
export function retainNeedsYouSet(): () => void {
  if (readers++ === 0)
    stop = liveHub.watch("needsYou", "all", (snapshot) =>
      openItemsStore.setState({ items: needsYouItemsOf(snapshot.snapshot) }),
    );
  return () => {
    if (--readers > 0) return;
    stop?.();
    stop = null;
    openItemsStore.setState({ items: [] });
  };
}

/** The order a session's items are told in when it has several: an ask before a question
 *  before a block, a stop that asks it to look, a cap, a failure or a merge card. */
const RANK: Record<NeedsYouItemKind, number> = {
  permission: 0,
  question: 1,
  blocked: 2,
  attention: 3,
  capped: 4,
  failed: 5,
  merge: 6,
};

/** What one session waits on the person for. */
export interface SessionNeed {
  kind: NeedsYouItemKind;
  /** The question's text, for an item that asks one. */
  question: string | null;
}

/** The one rule every needs-you surface reads: the first of `session`'s items (by {@link RANK})
 *  and that item's question, or null when the set holds none from it. */
function needOf(items: readonly NeedsYouItem[], session: string): SessionNeed | null {
  return (session && needsBySession(items).get(session)) || null;
}

/** Each session's need, by the rule {@link needOf} reads. */
export function needsBySession(items: readonly NeedsYouItem[]): Map<string, SessionNeed> {
  const out = new Map<string, SessionNeed>();
  for (const item of items) {
    const had = out.get(item.session);
    if (!had || RANK[item.kind] < RANK[had.kind])
      out.set(item.session, { kind: item.kind, question: item.question || null });
  }
  return out;
}

/** What waits on the person from `sessionId` ({@link needOf}), or no kind. */
export function useOpenItemOf(sessionId: string): {
  kind: NeedsYouItemKind | null;
  question: string | null;
} {
  useEffect(retainNeedsYouSet, []);
  return openItemsStore(
    useShallow((s) => {
      const need = needOf(s.items, sessionId);
      return { kind: need?.kind ?? null, question: need?.question ?? null };
    }),
  );
}

/** Every session's need, for a reader that joins many sessions (the roster). */
export function useWaitingBySession(): ReadonlyMap<string, SessionNeed> {
  useEffect(retainNeedsYouSet, []);
  const items = openItemsStore((s) => s.items);
  return useMemo(() => needsBySession(items), [items]);
}

/** Whether the set holds an item from `session` now, outside render (a keep predicate). The set
 *  is read only while something retains it. */
export function waitsNow(session: string): boolean {
  return needOf(openItemsStore.getState().items, session) !== null;
}

/** Whether the set holds an item from each of `sessionIds`, for a bar of tabs: the same read as
 *  {@link useOpenItemOf}, so a tab's flag and its face's mark always agree. */
export function useOpenItemsOf(sessionIds: readonly string[]): boolean[] {
  useEffect(retainNeedsYouSet, []);
  return openItemsStore(
    useShallow((s) => sessionIds.map((id) => !!id && s.items.some((item) => item.session === id))),
  );
}

/** Tests: the set holds `rows`, as the host would publish them. */
export function setNeedsYouRowsForTests(rows: readonly HubRow[]): void {
  openItemsStore.setState({ items: needsYouItemsOf(rows) });
}

/** Tests start from no reader and an empty set. */
export function resetNeedsYouSetForTests(): void {
  stop?.();
  stop = null;
  readers = 0;
  openItemsStore.setState({ items: [] });
}
