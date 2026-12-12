// SPDX-License-Identifier: MIT
import { Button } from "@/components/ui/button";
import { goToSession } from "@/features/inbox/actions";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { workspaceLabel } from "@/features/weft/hooks/use-sessions-needing-you";

import { useSessionHomeWorkspace } from "../lib/cli-workspace/store/terminal-selectors";

/** A tile's terminal while its session's place is not known yet, or while it moves in. */
export const terminalSkeleton = (
  <div data-tile-skeleton="terminal" className="h-full w-full bg-muted/40" />
);

/** A tile whose terminal shows somewhere else (a workspace strip, another team's tile): where it
 *  is, and a button that goes there. A session shows in one place at a time, so the tile never
 *  draws a second, blank copy. */
export function TerminalShownElsewhere({ sessionId, name }: { sessionId: string; name?: string }) {
  const where = workspaceLabel(useSessionHomeWorkspace(sessionId));
  const handle = useInboxSessionsStore(
    (s) => s.sessions?.find((row) => row.sessionId === sessionId)?.handle,
  );
  return (
    <div
      data-terminal-shown-elsewhere={sessionId}
      className="flex h-full flex-col items-center justify-center gap-2 p-4 text-sm text-muted-foreground"
    >
      {`${name ? `${name}'s terminal` : "This terminal"} shows in ${where}.`}
      <Button
        size="sm"
        variant="outline"
        data-testid="terminal-shown-elsewhere-go"
        onClick={() => void goToSession(handle ?? sessionId)}
      >
        Go to it
      </Button>
    </div>
  );
}
