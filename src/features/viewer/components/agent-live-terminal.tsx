// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import { TerminalSlot } from "@/shared/terminal/terminal-slot";
import {
  terminalManager,
  type DisplayOpts,
  type TerminalDisplayReference,
  type TerminalManager,
} from "@/shared/terminal/terminal-manager";

/**
 * An agent's live terminal in a view of its own (the quick view), typed into and showing output
 * whatever else shows the session:
 * - while a shown tile holds the session, a mirror: both stay live, and the tile keeps the PTY's
 *   size;
 * - while none does, the display itself, borrowed: this view sizes the PTY and gives the display
 *   back when it closes.
 *
 * It switches as the tile shows or hides. It takes focus as it first opens, never on a switch:
 * the tile that just showed may have it. Esc typed into it is the terminal's (xterm handles it
 * and marks it handled), so a sheet around it closes only on an Esc nothing handled.
 */
export function AgentLiveTerminal({
  sessionId,
  display,
  manager = terminalManager,
}: {
  sessionId: TerminalDisplayReference;
  display: DisplayOpts;
  manager?: TerminalManager;
}) {
  const watchShown = useCallback(
    (listener: () => void) => manager.watchShown(sessionId, listener),
    [manager, sessionId],
  );
  const inTile = useSyncExternalStore(watchShown, () => manager.holdsVisible(sessionId));
  const opened = useRef(false);
  useEffect(() => {
    opened.current = true;
  }, []);
  return (
    <TerminalSlot
      key={inTile ? "mirror" : "borrow"}
      sessionId={sessionId}
      display={display}
      manager={manager}
      active
      mirror={inTile}
      borrow={!inTile}
      focusOnReveal
      focusOnMount={!opened.current}
    />
  );
}
