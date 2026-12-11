// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useState } from "react";

import type { InboxSource } from "../api";
import { lastInboxRead, rememberInboxRead } from "./inbox-read-cache";
import { readInbox, reloadInbox, type InboxLoader } from "./inbox-reader";

export interface InboxRead<T> {
  data: T | null;
  source: InboxSource | null;
  error: string | null;
  reload: () => Promise<void>;
}

const NO_EVENTS: readonly string[] = [];

/**
 * Read `load` now and again on every inbox or agent-state change, and on each of `also` (a
 * stable list of further events). `key` names what is read; a result for an older key is
 * never shown under a newer one. Every reader of the same `load` and `key` shares its reads
 * (`inbox-reader.ts`), and a burst of changes reads it once.
 */
export function useInboxRead<T>(
  key: string | null,
  /** A stable loader (a module-level function): what it reads is named by `key`. */
  load: (key: string) => Promise<{ dto: T; source: InboxSource }>,
  also: readonly string[] = NO_EVENTS,
  /** Given the read it replaces and the one that came, the one to show: where it can keep
   *  what did not change, so what shows it does not render again. */
  keep?: (prev: T | null, next: T) => T,
): InboxRead<T> {
  const [state, setState] = useState<{ key: string; data: T; source: InboxSource } | null>(() => {
    if (key === null) return null;
    const kept = lastInboxRead(key);
    return kept ? { key, data: kept.data as T, source: kept.source } : null;
  });
  // The error is kept with its key, like the data: an older key's failure never shows under
  // a newer one.
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    if (key === null) return;
    return readInbox(load as InboxLoader, key, also, (read) => {
      if ("error" in read) {
        setFailure({ key, message: read.error });
        return;
      }
      const dto = read.dto as T;
      setState((s) => {
        const prev = s?.key === key ? s : null;
        const data = keep ? keep(prev?.data ?? null, dto) : dto;
        // Nothing changed: the same state, so nothing that shows it renders again.
        if (prev && prev.data === data && prev.source === read.source) return prev;
        const next = { key, data, source: read.source };
        rememberInboxRead(key, next);
        return next;
      });
      setFailure(null);
    });
  }, [key, load, also, keep]);

  const reload = useCallback(
    () => (key === null ? Promise.resolve() : reloadInbox(load as InboxLoader, key)),
    [key, load],
  );

  // A key this hook never read here, but one it did elsewhere: its kept read shows meanwhile.
  const kept = key !== null && state?.key !== key ? lastInboxRead(key) : undefined;
  const current =
    state && state.key === key
      ? state
      : kept && key !== null
        ? { key, data: kept.data as T, source: kept.source }
        : null;
  const error = failure && failure.key === key ? failure.message : null;
  return { data: current?.data ?? null, source: current?.source ?? null, error, reload };
}
