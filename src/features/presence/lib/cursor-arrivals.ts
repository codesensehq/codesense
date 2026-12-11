// SPDX-License-Identifier: MIT
/**
 * When an agent's cursor reached its target: the cursor layer reports it, and a tile's driver
 * waits on it so the agent's click lands once the person sees the cursor there (arrive, settle,
 * press), never before. A cursor that is not drawn (its tile hidden, the agent hidden from the
 * person) never holds an action: the wait ends at once, and every wait ends by a cap.
 */

/** Per session, the step time (`presence.at`) of the latest target its cursor reached. */
const reached = new Map<string, number>();
const waiters = new Map<string, Array<{ since: number; resolve: () => void }>>();

/** The cursor of `session` reached the target of the step at `at`. */
export function reportArrival(session: string, at: number): void {
  if ((reached.get(session) ?? -Infinity) >= at) return;
  reached.set(session, at);
  const waiting = waiters.get(session);
  if (!waiting) return;
  const still = waiting.filter((w) => {
    if (w.since > at) return true;
    w.resolve();
    return false;
  });
  if (still.length) waiters.set(session, still);
  else waiters.delete(session);
}

/** Whether a cursor for `session` is drawn now. */
const drawn = (session: string) =>
  !!document.querySelector(`[data-agent-cursor="${CSS.escape(session)}"]`);

/**
 * Resolves once the cursor of `session` reached a target of a step at or after `since`; at once
 * when no cursor of it is drawn a few frames on, and after `capMs` whatever happens.
 */
export function awaitArrival(session: string, since: number, capMs = 1_400): Promise<void> {
  if ((reached.get(session) ?? -Infinity) >= since) return Promise.resolve();
  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(cap);
      const list = waiters.get(session)?.filter((w) => w.resolve !== finish);
      if (list?.length) waiters.set(session, list);
      else waiters.delete(session);
      resolve();
    };
    const cap = window.setTimeout(finish, capMs);
    waiters.set(session, [...(waiters.get(session) ?? []), { since, resolve: finish }]);
    // A step lands in presence on the next frame and its cursor is drawn on the one after: a
    // few frames on, no cursor means none will show this step.
    let frames = 4;
    const check = () => {
      if (done) return;
      if (drawn(session)) return;
      if (--frames > 0) requestAnimationFrame(check);
      else finish();
    };
    requestAnimationFrame(check);
  });
}

/** Tests: no arrival known, nothing waiting. */
export function resetArrivalsForTests(): void {
  reached.clear();
  waiters.clear();
}
