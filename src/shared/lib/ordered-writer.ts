// SPDX-License-Identifier: MIT
/**
 * Input to one terminal session, sent one write at a time and in the order it was typed. Each
 * write is its own IPC call that the host may run concurrently with the next, so two writes in
 * flight at once could reach the session in either order. While a write is in flight, what is
 * typed next waits behind it and goes as one write when it settles, failed or not.
 */
export function createOrderedWriter(
  send: (data: string) => Promise<unknown>,
): (data: string) => void {
  let inFlight = false;
  let queued = "";
  const next = (data: string) => {
    inFlight = true;
    void send(data)
      .catch(() => {})
      .finally(() => {
        inFlight = false;
        if (!queued) return;
        const more = queued;
        queued = "";
        next(more);
      });
  };
  return (data) => {
    if (!data) return;
    if (inFlight) queued += data;
    else next(data);
  };
}
