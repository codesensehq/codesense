// SPDX-License-Identifier: MIT
/**
 * What an agent waits on the person for, read from the host's one set of what waits on them (the
 * live hub's `needsYou` topic, `live_hub/needs_you.rs`), through the window's one reader of it
 * (`use-needs-you-set`) and its one rule, so a tile and its tab never disagree. An agent tile reads it here: its Waiting
 * line, its tab's mark, and the keep that holds its body mounted while it waits. Nothing here
 * decides what waits; a session is waiting while the set holds an item about it.
 *
 * Each read is by one session, so an item about another agent changes nothing in this tile.
 */
import { useEffect } from "react";
import { AGENT_STATUS_WORDS } from "@/shared/lib/agent-status-config";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import {
  retainNeedsYouSet,
  useOpenItemOf,
  useOpenItemsOf,
  waitsNow,
  type NeedsYouItemKind,
  type SessionNeed,
} from "@/features/weft/hooks/use-needs-you-set";
import { registerKeepPredicate } from "@/shared/tiling/tile-keep-alive";
import { useShallow } from "zustand/react/shallow";

import { runningSessionOfAgentKey } from "./session-of-agent-key";

/** What an item of the set asks of the person, as the host names it. */
type WaitKind = NeedsYouItemKind;

/** What one session waits on, by the needs-you set's one rule (`needOf`). */
export type AgentWaiting = SessionNeed;

/** What `sessionId` waits on, or null: the same read as its tab's needs mark. */
export function useAgentWaiting(sessionId: string): AgentWaiting | null {
  const { kind, question } = useOpenItemOf(sessionId);
  return kind ? { kind, question } : null;
}

/** Which of `keys` (agent tile keys) wait on the person, for a tab bar. */
export function useWaitingAgentKeys(keys: readonly string[]): string[] {
  const sessions = useInboxSessionsStore(
    useShallow((s) => keys.map((key) => runningSessionOfAgentKey(key, s.sessions) ?? "")),
  );
  const waiting = useOpenItemsOf(sessions);
  return keys.filter((_, i) => waiting[i]);
}

/** What a waiting item says after its status word: its question, else what it waits on. */
const WAIT_WORDS: Record<WaitKind, string> = {
  question: "",
  permission: "it asks for permission",
  merge: "a PR to merge or send back",
  capped: "paused at its spend cap",
  failed: "it stopped with an error",
  attention: "it stopped and asks you to look",
  blocked: "it is blocked",
};

/** The Waiting line: "Waiting on you · ‹question›", or what it waits on without one. */
export function waitingLine(waiting: AgentWaiting): string {
  const word = AGENT_STATUS_WORDS["awaiting-answer"];
  const what = waiting.question ?? WAIT_WORDS[waiting.kind] ?? "";
  return what ? `${word} · ${what}` : word;
}

/** The keep predicate: an agent tile key whose running session waits on the person. Its hidden
 *  body stays mounted when the tile host lets others go. */
export function keepWaitingAgent(key: string): boolean {
  const session = runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
  return !!session && waitsNow(session);
}

let keepers = 0;
let unregister: (() => void) | null = null;
function keep() {
  const unwatch = retainNeedsYouSet();
  if (++keepers === 1) unregister = registerKeepPredicate(keepWaitingAgent);
  return () => {
    unwatch();
    if (--keepers === 0) {
      unregister?.();
      unregister = null;
    }
  };
}

/** While any agent body is mounted, a waiting agent's body is never evicted. */
export function useKeepWaitingAgents(): void {
  useEffect(keep, []);
}
