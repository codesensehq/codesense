// SPDX-License-Identifier: MIT
/**
 * The caught-up pill: back on an agent's CLI after output came in while its chat covered it,
 * "Show first new line" floats over the terminal and scrolls to where that output starts. It
 * stays until the person types in the terminal or scrolls it; nothing is written into the
 * terminal (its slot keeps the line as a marker, `TerminalSlot`'s `onCaughtUp`).
 */
import { ArrowUp } from "lucide-react";

import { useFirstNewLine } from "../stores/held-output-store";

export function AgentCaughtUpPill({ sessionId, shown }: { sessionId: string; shown: boolean }) {
  const showFirstNewLine = useFirstNewLine(sessionId);
  if (!shown || !showFirstNewLine) return null;
  return (
    <button
      type="button"
      data-caught-up-pill=""
      onClick={showFirstNewLine}
      className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-popover px-3 py-1 text-xs text-popover-foreground shadow-md hover:bg-accent hover:text-accent-foreground"
    >
      <ArrowUp size={12} aria-hidden />
      Show first new line
    </button>
  );
}
