// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from "react";
import { listenScoped } from "@/shared/windows/listen-scoped";

import { logger } from "@/shared/lib/logger";
import { safeUnlisten } from "@/shared/lib/tauri-listeners";
import { AGENT_INBOX_CHANGED_EVENT, AGENT_STATE_CHANGED_EVENT } from "@/tauri/events";

import type { InboxSource } from "../api";
import { lastInboxRead, rememberInboxRead } from "./inbox-read-cache";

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
 * never shown under a newer one.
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
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (key === null) return;
    const mine = ++seq.current;
    try {
      const { dto, source } = await load(key);
      if (mine !== seq.current) return;
      setState((s) => {
        const next = { key, data: keep ? keep(s?.key === key ? s.data : null, dto) : dto, source };
        rememberInboxRead(key, next);
        return next;
      });
      setFailure(null);
    } catch (err) {
      if (mine !== seq.current) return;
      const message = err instanceof Error ? err.message : String(err);
      logger.info("inbox", `Inbox read failed: ${message}`);
      setFailure({ key, message });
    }
  }, [key, load, keep]);

  useEffect(() => {
    if (key === null) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the read lands asynchronously
    void reload();
    const subs = [AGENT_INBOX_CHANGED_EVENT, AGENT_STATE_CHANGED_EVENT, ...also].map((event) =>
      // No event bus (a plain browser, a test): the read still happens once.
      listenScoped(event, "every-window", () => void reload()).catch(() => () => {}),
    );
    return () => {
      for (const sub of subs) void sub.then(safeUnlisten).catch(() => {});
    };
  }, [key, reload, also]);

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
