// SPDX-License-Identifier: MIT
/**
 * The last inbox read by key, kept across mounts (`useInboxRead`): a chat that mounts again (its
 * pane hidden and shown, its tile kept and shown again) opens on what it last showed and reads
 * anew behind it, so an already-loaded chat never says Loading again. Bounded: the oldest reads
 * go first. Its own module, with no runtime imports, so the test setup can clear it between tests.
 */
import type { InboxSource } from "../api";

export interface CachedInboxRead {
  data: unknown;
  source: InboxSource;
}

const lastReads = new Map<string, CachedInboxRead>();
const LAST_READS_MAX = 64;

/** The read last kept for `key`, if any. */
export function lastInboxRead(key: string): CachedInboxRead | undefined {
  return lastReads.get(key);
}

/** Keeps `read` as the last for `key`, dropping the oldest key past the cap. */
export function rememberInboxRead(key: string, read: CachedInboxRead): void {
  lastReads.delete(key);
  lastReads.set(key, read);
  if (lastReads.size > LAST_READS_MAX) {
    const oldest = lastReads.keys().next().value;
    if (oldest !== undefined) lastReads.delete(oldest);
  }
}

/** Forgets every kept read, so a test starts with none. */
export function resetInboxReadsForTests(): void {
  lastReads.clear();
}
