// SPDX-License-Identifier: MIT
/**
 * The one rule for a focus move the person did not ask for: an agent's open, reveal or switch, an
 * event, a live update. Such a move lands only where the keyboard is free: nothing has focus (the
 * page itself), or focus is already inside the place it moves to. The person typing in a tile, a
 * pane or a chat keeps the keyboard; the agent's change still happens, only focus stays.
 *
 * A move runs as the agent's inside `asAgent`, which covers what it calls synchronously. Work it
 * defers (a frame later, after an await) captures `unasked()` first and checks `mayTakeFocus` with
 * it when it lands.
 */

let agentDepth = 0;

/** Runs `change` as an agent's: every focus move it makes goes through `mayTakeFocus`. */
export function asAgent<T>(change: () => T): T {
  agentDepth += 1;
  try {
    return change();
  } finally {
    agentDepth -= 1;
  }
}

/** Whether the code running now is an agent's change, inside `asAgent`. */
export function unasked(): boolean {
  return agentDepth > 0;
}

/** Whether nothing holds the keyboard: focus is on the page itself, or nowhere. */
function keyboardFree(): boolean {
  if (typeof document === "undefined") return true;
  const active = document.activeElement;
  return !active || active === document.body || active === document.documentElement;
}

/**
 * Whether a focus move may land: always for the person's own (`asked`), and for one they did not
 * ask for only when the keyboard is free or already inside the place it moves to (`inside`, from
 * the focused element).
 */
export function mayTakeFocus(
  inside: (focused: Element) => boolean,
  asked: boolean = !unasked(),
): boolean {
  if (asked || keyboardFree()) return true;
  return inside(document.activeElement as Element);
}

/** Captures whose change the code running now is, for the work it defers: the returned runner
 *  runs that work as the agent's again when it was. */
export function deferOrigin(): <T>(run: () => T) => T {
  return unasked() ? asAgent : (run) => run();
}
