// SPDX-License-Identifier: MIT
/**
 * One shared read of each inbox (a loader and the key it reads): every `useInboxRead` of it gets
 * the same reads, and a burst of change events (an agent's state and inbox change many times a
 * second while it works) reads it once, after the burst. An explicit reload reads at once, or
 * once more after the read already running. The read and its listeners go with its last reader.
 */
import { listenScoped } from "@/shared/windows/listen-scoped";

import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { AGENT_INBOX_CHANGED_EVENT, AGENT_STATE_CHANGED_EVENT } from "@/tauri/events";

import type { InboxSource } from "../api";

export type InboxLoader = (key: string) => Promise<{ dto: unknown; source: InboxSource }>;
export type InboxReadResult = { dto: unknown; source: InboxSource } | { error: string };

/** How long change events are gathered before the inbox is read again. */
export const INBOX_EVENT_COALESCE_MS = 50;

interface Reader {
  readers: Set<(read: InboxReadResult) => void>;
  events: Map<string, Promise<() => void>>;
  running: Promise<void> | null;
  /** The read queued behind the running one: one, however many asked. */
  next: Promise<void> | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const byLoader = new Map<InboxLoader, Map<string, Reader>>();

function start(load: InboxLoader, key: string, r: Reader): Promise<void> {
  const run = load(key)
    .then(
      (read): InboxReadResult => read,
      (err): InboxReadResult => {
        const message = err instanceof Error ? err.message : String(err);
        logger.info("inbox", `Inbox read failed: ${message}`);
        return { error: message };
      },
    )
    .then((read) => {
      for (const reader of r.readers) reader(read);
    })
    .finally(() => {
      if (r.running === run) r.running = null;
    });
  r.running = run;
  return run;
}

function request(load: InboxLoader, key: string, r: Reader): Promise<void> {
  if (r.next) return r.next;
  if (!r.running) return start(load, key, r);
  r.next = r.running.then(() => {
    r.next = null;
    return start(load, key, r);
  });
  return r.next;
}

/**
 * Reads `key` with `load` for `onRead` now, and again after each inbox or agent-state change and
 * each of `also`. Returns the stop.
 */
export function readInbox(
  load: InboxLoader,
  key: string,
  also: readonly string[],
  onRead: (read: InboxReadResult) => void,
): () => void {
  const readers = byLoader.get(load) ?? new Map<string, Reader>();
  byLoader.set(load, readers);
  let r = readers.get(key);
  if (!r) {
    r = { readers: new Set(), events: new Map(), running: null, next: null, timer: null };
    readers.set(key, r);
  }
  const reader = r;
  reader.readers.add(onRead);
  for (const event of [AGENT_INBOX_CHANGED_EVENT, AGENT_STATE_CHANGED_EVENT, ...also]) {
    if (reader.events.has(event)) continue;
    const changed = () => {
      reader.timer ??= setTimeout(() => {
        reader.timer = null;
        void request(load, key, reader);
      }, INBOX_EVENT_COALESCE_MS);
    };
    // No event bus (a plain browser, a test): the read still happens once.
    reader.events.set(
      event,
      listenScoped(event, "every-window", changed).catch(() => () => {}),
    );
  }
  // A read already running answers a reader that joins it.
  if (!reader.running) void start(load, key, reader);
  return () => {
    reader.readers.delete(onRead);
    if (reader.readers.size > 0) return;
    if (reader.timer) clearTimeout(reader.timer);
    for (const sub of reader.events.values()) void sub.then(safeUnlisten).catch(() => {});
    readers.delete(key);
    if (readers.size === 0) byLoader.delete(load);
  };
}

/** Reads `key` again for every reader of it: at once, or once after the read running. */
export function reloadInbox(load: InboxLoader, key: string): Promise<void> {
  const r = byLoader.get(load)?.get(key);
  return r ? request(load, key, r) : Promise.resolve();
}
