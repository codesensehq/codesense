// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useSyncExternalStore } from "react";

/**
 * Sends the person has made that the thread has not shown back yet: each shows at once as a
 * pending row, and is matched to the stored message by the client id the send carried (or, once
 * the send returned, the message id), so the row becomes the stored one in place, with no
 * duplicate, whichever of the send's result and the thread's re-read lands first. A failed send
 * stays, with its text, until it is retried or dismissed.
 *
 * The state is kept per thread (`scope`) outside any component, so a failure is still there when
 * the person comes back to the thread.
 */
export interface PendingSend {
  /** Names the message from the moment it is sent; the backend stores it with the message. */
  clientId: string;
  text: string;
  status: "sending" | "failed";
  /** Why a failed send failed. */
  error: string | null;
  /** False when the backend refused the message: sending it again as it stands is refused too. */
  retryable: boolean;
  /** The stored message's id, once the send has returned. */
  messageId: number | null;
  createdAtMs: number;
  /** Sends it, now and again on a retry: reports back through `markStored` or `markFailed`, and
   *  settles once the send has. */
  deliver: (send: PendingSend) => Promise<void>;
}

/** What the thread already shows: the client ids and message ids of its messages. */
export interface SeenSends {
  clientIds: ReadonlySet<string>;
  messageIds: ReadonlySet<number>;
}

const newClientId = (): string => globalThis.crypto.randomUUID();

const scopes = new Map<string, readonly PendingSend[]>();
/** Each thread's deliveries run one after another, so the backend stores them in the order they
 *  were typed even when one call is slower than the next. */
const tails = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
const NONE: readonly PendingSend[] = [];

const read = (scope: string): readonly PendingSend[] => scopes.get(scope) ?? NONE;

function write(scope: string, next: readonly PendingSend[]) {
  if (next.length === 0) scopes.delete(scope);
  else scopes.set(scope, next);
  for (const listener of [...listeners]) listener();
}

function change(scope: string, clientId: string, patch: (p: PendingSend) => PendingSend) {
  const rows = read(scope);
  if (!rows.some((p) => p.clientId === clientId)) return;
  write(
    scope,
    rows.map((p) => (p.clientId === clientId ? patch(p) : p)),
  );
}

const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => void listeners.delete(notify);
};

/** Forget every thread's sends (the state is module-wide, so a test starts clean). */
export function resetPendingSends() {
  scopes.clear();
  tails.clear();
  for (const listener of [...listeners]) listener();
}

/** Run `send`'s delivery once the thread's earlier deliveries have settled. */
function enqueue(scope: string, send: PendingSend) {
  const run = (tails.get(scope) ?? Promise.resolve())
    .then(() => send.deliver(send))
    // A delivery reports its own failure; one that throws must not stall the thread's queue.
    .catch(() => {});
  tails.set(scope, run);
  void run.then(() => {
    if (tails.get(scope) === run) tails.delete(scope);
  });
}

/** Add a send of `text` to `scope`, sending, and start it (after the thread's earlier sends):
 *  `deliver` reports back through `markStored` or `markFailed`, and runs again on a retry. */
export function beginSend(
  scope: string,
  text: string,
  deliver: (send: PendingSend) => Promise<void>,
): PendingSend {
  const send: PendingSend = {
    clientId: newClientId(),
    text,
    status: "sending",
    error: null,
    retryable: true,
    messageId: null,
    createdAtMs: Date.now(),
    deliver,
  };
  write(scope, [...read(scope), send]);
  enqueue(scope, send);
  return send;
}

/** The send returned: `messageId` is the stored message, which the thread may show already. */
export function markStored(scope: string, clientId: string, messageId: number) {
  change(scope, clientId, (p) => ({ ...p, messageId }));
}

/** The send failed: the row stays, marked, with its text. */
export function markFailed(scope: string, clientId: string, error: string, retryable = true) {
  change(scope, clientId, (p) => ({ ...p, status: "failed", error, retryable }));
}

/** Send a failed row again under the same client id. Both backends match a send they already
 *  stored by that id (the inbox by its retry key, the story chat by a lookup in its log), so a
 *  retry whose first attempt landed, with its reply lost, is that message and not a second one. */
export function retrySend(scope: string, clientId: string) {
  const row = read(scope).find((p) => p.clientId === clientId);
  if (!row || row.status !== "failed") return;
  const again: PendingSend = { ...row, status: "sending", error: null, retryable: true };
  change(scope, clientId, () => again);
  enqueue(scope, again);
}

/** Drop a row without sending it (the person dismissed a failure). */
export function discardSend(scope: string, clientId: string) {
  write(
    scope,
    read(scope).filter((p) => p.clientId !== clientId),
  );
}

/** What `messages` already show. */
export function seenSends<M>(
  messages: readonly M[] | null,
  idOf: (m: M) => number,
  clientIdOf: (m: M) => string | null | undefined,
): SeenSends {
  const clientIds = new Set<string>();
  const messageIds = new Set<number>();
  for (const m of messages ?? []) {
    messageIds.add(idOf(m));
    const client = clientIdOf(m);
    if (client) clientIds.add(client);
  }
  return { clientIds, messageIds };
}

const shown = (p: PendingSend, seen: SeenSends) =>
  seen.clientIds.has(p.clientId) || (p.messageId !== null && seen.messageIds.has(p.messageId));

/**
 * `scope`'s sends the thread does not show yet, oldest first. `seen` must be memoized: the rows
 * keep their identity until a send changes or the thread shows one of them, so a row that did
 * not change does not render again. A send the thread has shown is dropped from the store.
 */
export function usePendingSends(scope: string, seen: SeenSends): readonly PendingSend[] {
  const all = useSyncExternalStore(
    subscribe,
    () => read(scope),
    () => NONE,
  );
  const rows = useMemo(() => {
    const open = all.filter((p) => !shown(p, seen));
    return open.length === all.length ? all : open;
  }, [all, seen]);
  useEffect(() => {
    // The store as it is now: a send begun, stored or failed since this render is kept as it is.
    const live = read(scope);
    const open = live.filter((p) => !shown(p, seen));
    if (open.length !== live.length) write(scope, open);
  }, [scope, seen, all]);
  return rows;
}
