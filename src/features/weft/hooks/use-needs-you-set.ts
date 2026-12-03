// SPDX-License-Identifier: MIT
/**
 * The one needs-you set as the host publishes it (`needsYou`, every team; `live_hub/needs_you.rs`),
 * read by session. One watch serves every reader in the window and ends with the last one. A
 * reader takes its own session's kind and question, so a change about another session redraws
 * nothing there.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { liveHub } from "@/features/dashboard/lib/live-hub";

/** Why an item waits on the person, as the set names it. */
export type NeedsYouItemKind = "question" | "permission" | "merge" | "capped" | "failed";

interface NeedsYouItem {
  id: string;
  kind: NeedsYouItemKind;
  /** The session it is about: a card's sender, or the agent itself. */
  session: string;
  /** An open question's text. */
  question?: string;
}

const KINDS: ReadonlySet<string> = new Set(["question", "permission", "merge", "capped", "failed"]);

const openItemsStore = create<{ items: readonly NeedsYouItem[] }>(() => ({ items: [] }));

let readers = 0;
let stop: (() => void) | null = null;

function retain(): () => void {
  if (readers++ === 0)
    stop = liveHub.watch("needsYou", "all", (snapshot) => {
      const items = (snapshot.snapshot as Array<Record<string, unknown>>).flatMap((row) =>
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
      openItemsStore.setState({ items });
    });
  return () => {
    if (--readers > 0) return;
    stop?.();
    stop = null;
    openItemsStore.setState({ items: [] });
  };
}

/** The order a session's items are told in when it has several: an ask before a question
 *  before a cap, a failure or a merge card. */
const RANK: Record<NeedsYouItemKind, number> = {
  permission: 0,
  question: 1,
  capped: 2,
  failed: 3,
  merge: 4,
};

/** What waits on the person from `sessionId`: the first of its items in the set (by
 *  {@link RANK}) and that item's question, or none. */
export function useOpenItemOf(sessionId: string): {
  kind: NeedsYouItemKind | null;
  question: string | null;
} {
  useEffect(retain, []);
  return openItemsStore(
    useShallow((s) => {
      let first: NeedsYouItem | null = null;
      if (sessionId)
        for (const item of s.items)
          if (item.session === sessionId && (!first || RANK[item.kind] < RANK[first.kind]))
            first = item;
      return { kind: first?.kind ?? null, question: first?.question ?? null };
    }),
  );
}

/** Whether the set holds an item from each of `sessionIds`, for a bar of tabs: the same read as
 *  {@link useOpenItemOf}, so a tab's flag and its face's mark always agree. */
export function useOpenItemsOf(sessionIds: readonly string[]): boolean[] {
  useEffect(retain, []);
  return openItemsStore(
    useShallow((s) => sessionIds.map((id) => !!id && s.items.some((item) => item.session === id))),
  );
}

/** Tests start from no reader and an empty set. */
export function resetNeedsYouSetForTests(): void {
  stop?.();
  stop = null;
  readers = 0;
  openItemsStore.setState({ items: [] });
}
