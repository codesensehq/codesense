// SPDX-License-Identifier: MIT
/**
 * The one rule for a focus move the person did not ask for: an agent's open, reveal or switch, an
 * event, a live update. Such a move lands only where the keyboard is free: nothing has focus (the
 * page itself), focus is already inside the place it moves to, or focus is in the agent's own tile
 * (the person is talking to that agent). The person typing in another tile, a pane or a chat keeps
 * the keyboard; the agent's change still happens, only focus stays.
 *
 * A move runs as the agent's inside `asAgent`, which covers what it calls synchronously. Work it
 * defers (a frame later, after an await) captures `unasked()` first and checks `mayTakeFocus` with
 * it when it lands.
 */

/** The agents whose changes are running, innermost last: each its own tile's key, when known. */
const agents: Array<string | null> = [];

/** Runs `change` as an agent's, the one whose own tile is `ownTile` (its terminal's tile key)
 *  when known: every focus move it makes goes through `mayTakeFocus`. */
export function asAgent<T>(change: () => T, ownTile: string | null = null): T {
  agents.push(ownTile);
  try {
    return change();
  } finally {
    agents.pop();
  }
}

/** Whether the code running now is an agent's change, inside `asAgent`. */
export function unasked(): boolean {
  return agents.length > 0;
}

/** Whether keyboard focus is in the own tile of the agent whose change is running: the person is
 *  typing to that agent, so a move it asks for is theirs too. */
export function inAgentsOwnTile(): boolean {
  const tile = agents.at(-1);
  if (!tile || typeof document === "undefined") return false;
  return !!document.activeElement?.closest(`[data-tile-body="${CSS.escape(tile)}"]`);
}

/** Whether nothing holds the keyboard: focus is on the page itself, or nowhere. */
export function nothingHasFocus(): boolean {
  if (typeof document === "undefined") return true;
  const active = document.activeElement;
  return !active || active === document.body;
}

/**
 * Whether a focus move may land: always for the person's own (`asked`), and for one they did not
 * ask for only when the keyboard is free or already inside the place it moves to (`inside`; with
 * none, only when it is free).
 */
export function mayTakeFocus(
  inside: () => boolean = () => false,
  asked: boolean = !unasked(),
): boolean {
  return asked || nothingHasFocus() || inside() || inAgentsOwnTile();
}

/** Captures whose change the code running now is, for the work it defers: the returned runner
 *  runs that work as the agent's again when it was. */
export function deferOrigin(): <T>(run: () => T) => T {
  if (!unasked()) return (run) => run();
  const ownTile = agents.at(-1) ?? null;
  return (run) => asAgent(run, ownTile);
}
