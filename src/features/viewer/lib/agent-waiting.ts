// SPDX-License-Identifier: MIT
/**
 * What an agent waits on the person for, read from the host's one set of what waits on them (the
 * live hub's `needsYou` topic, `live_hub/needs_you.rs`). An agent tile reads it here: its Waiting
 * line, its tab's mark, and the keep that holds its body mounted while it waits. Nothing here
 * decides what waits; a session is waiting while the set holds an item about it.
 *
 * Each read is by one session, so an item about another agent changes nothing in this tile.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { liveHub, type HubRow } from "@/features/dashboard/lib/live-hub";
import { registerKeepPredicate } from "@/shared/tiling/tile-keep-alive";

import { runningSessionOfAgentKey } from "./session-of-agent-key";

const TOPIC = "needsYou";

/** What an item of the set asks of the person, as the host names it. */
type WaitKind = "question" | "permission" | "merge" | "capped" | "failed";

/** What one session waits on: the first item about it, or the first that asks a question. */
export interface AgentWaiting {
  kind: WaitKind;
  /** The question's text, for an item that asks one. */
  question: string | null;
}

interface WaitingState {
  bySession: ReadonlyMap<string, AgentWaiting>;
}

export const useAgentWaitingStore = create<WaitingState>()(() => ({ bySession: new Map() }));

/** The set's rows by the session each is about. */
export function waitingBySession(rows: readonly HubRow[]): Map<string, AgentWaiting> {
  const out = new Map<string, AgentWaiting>();
  for (const row of rows) {
    const session = typeof row.session === "string" ? row.session : "";
    if (!session) continue;
    const question = typeof row.question === "string" && row.question ? row.question : null;
    const had = out.get(session);
    if (had && (had.question || !question)) continue;
    out.set(session, { kind: row.kind as WaitKind, question });
  }
  return out;
}

let watchers = 0;
let stop: (() => void) | null = null;
function watch() {
  if (++watchers === 1)
    stop = liveHub.watch(TOPIC, "all", (snapshot) =>
      useAgentWaitingStore.setState({ bySession: waitingBySession(snapshot.snapshot) }),
    );
  return () => {
    if (--watchers === 0) {
      stop?.();
      stop = null;
      // Unwatched, the set goes stale: forget it, so no reader acts on an old snapshot.
      useAgentWaitingStore.setState({ bySession: new Map() });
    }
  };
}

/** What `sessionId` waits on, or null. Compared by its fields, so a new snapshot that leaves this
 *  session's item as it was renders nothing. */
export function useAgentWaiting(sessionId: string): AgentWaiting | null {
  useEffect(watch, []);
  const kind = useAgentWaitingStore((s) => s.bySession.get(sessionId)?.kind ?? null);
  const question = useAgentWaitingStore((s) => s.bySession.get(sessionId)?.question ?? null);
  return kind ? { kind, question } : null;
}

/** Which of `keys` (agent tile keys) wait on the person, for a tab bar. Each read is compared by
 *  its items, so an item about an agent no tab holds, or a change to another session, renders
 *  nothing. */
export function useWaitingAgentKeys(keys: readonly string[]): string[] {
  useEffect(watch, []);
  const sessions = useInboxSessionsStore(
    useShallow((s) => keys.map((key) => runningSessionOfAgentKey(key, s.sessions) ?? "")),
  );
  return useAgentWaitingStore(
    useShallow((s) => keys.filter((_, i) => !!sessions[i] && s.bySession.has(sessions[i]))),
  );
}

/** Whether each of `sessionIds` waits on the person, for a bar of terminal tabs. Compared by its
 *  items, so a change to another session renders nothing. */
export function useWaitingSessions(sessionIds: readonly string[]): boolean[] {
  useEffect(watch, []);
  return useAgentWaitingStore(useShallow((s) => sessionIds.map((id) => s.bySession.has(id))));
}

/** What a waiting item says after "Waiting for you": its question, else what it waits on. */
const WAIT_WORDS: Record<WaitKind, string> = {
  question: "",
  permission: "it asks for permission",
  merge: "a PR to merge or send back",
  capped: "paused at its spend cap",
  failed: "it stopped with an error",
};

/** The Waiting line: "Waiting for you · ‹question›", or what it waits on without one. */
export function waitingLine(waiting: AgentWaiting): string {
  const what = waiting.question ?? WAIT_WORDS[waiting.kind] ?? "";
  return what ? `Waiting for you · ${what}` : "Waiting for you";
}

/** The keep predicate: an agent tile key whose running session waits on the person. Its hidden
 *  body stays mounted when the tile host lets others go. */
export function keepWaitingAgent(key: string): boolean {
  const session = runningSessionOfAgentKey(key, useInboxSessionsStore.getState().sessions);
  return !!session && useAgentWaitingStore.getState().bySession.has(session);
}

let keepers = 0;
let unregister: (() => void) | null = null;
function keep() {
  const unwatch = watch();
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
