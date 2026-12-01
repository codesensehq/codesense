// SPDX-License-Identifier: MIT
/**
 * What a person types into a terminal display, told apart from the reports the terminal sends by
 * itself, for whoever needs to know a session was answered in its CLI (a permission card).
 */

const ESC = "\x1b";

/**
 * Whether `data` is only reports a terminal sends by itself, never a keystroke: focus in/out
 * (`ESC [I` / `ESC [O`), a cursor-position, device-attributes or mode reply (`ESC [ … R` /
 * `ESC [ … c` / `ESC [ … $ y`), an OSC reply (`ESC ] … BEL` or `ESC ] … ESC \`), or a DCS reply
 * (`ESC P … ESC \`). The same rule as the app's `write_pty` (`is_terminal_report`, `pty.rs`).
 */
export function isTerminalReport(data: string): boolean {
  let at = 0;
  while (at < data.length) {
    if (data[at] !== ESC) return false;
    const kind = data[at + 1];
    if (kind === "[") {
      let end = at + 2;
      while (end < data.length && /[0-9;?>$]/.test(data[end])) end++;
      const params = end - (at + 2);
      const final = data[end];
      const ok =
        ((final === "I" || final === "O") && params === 0) ||
        ((final === "R" || final === "c") && params > 0) ||
        (final === "y" && params > 0 && data[end - 1] === "$");
      if (!ok) return false;
      at = end + 1;
    } else if (kind === "]") {
      const bel = data.indexOf("\x07", at + 2);
      const esc = data.indexOf(ESC, at + 2);
      if (esc >= 0 && (bel < 0 || esc < bel)) {
        if (data[esc + 1] !== "\\") return false;
        at = esc + 2;
      } else if (bel >= 0) {
        at = bel + 1;
      } else {
        return false;
      }
    } else if (kind === "P") {
      const end = data.indexOf(`${ESC}\\`, at + 2);
      if (end < 0) return false;
      at = end + 2;
    } else {
      return false;
    }
  }
  return true;
}

type PersonInputListener = (sessionId: string) => void;

const listeners = new Set<PersonInputListener>();

/** Call `listener` with the session each time a person types into one of its displays. */
export function onPersonInput(listener: PersonInputListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A display's input to `sessionId`: tells the listeners when a person typed it. */
export function notePersonInput(sessionId: string, data: string): void {
  if (listeners.size === 0 || isTerminalReport(data)) return;
  for (const listener of listeners) listener(sessionId);
}
