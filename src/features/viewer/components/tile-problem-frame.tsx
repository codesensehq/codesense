// SPDX-License-Identifier: MIT
/**
 * The frame every tile problem body draws in (`agent-failed-body.tsx`, `agent-offline-body.tsx`,
 * `view-failed-body.tsx`, `diff-gone-body.tsx`): its mark and headline, what it says below, and
 * its actions, the primary first. It fills its own tile's body only.
 */
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { StatusMark } from "@/shared/components/status-mark";
import type { StatusMarkKind } from "@/shared/lib/status-mark";

export function TileProblemFrame({
  kind,
  headline,
  mark,
  markLabel,
  children,
  actions,
}: {
  /** Names the body for tests and styles (`data-tile-problem`). */
  kind: string;
  headline: string;
  mark: StatusMarkKind;
  markLabel: string;
  children?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={headline}
      data-tile-problem={kind}
      className="flex h-full min-h-0 flex-col items-center justify-center gap-3 overflow-auto p-4 text-sm text-muted-foreground"
    >
      <p className="flex items-center gap-2 font-medium text-foreground">
        {/* Named here rather than through the mark's tooltip: the headline beside it says it. */}
        <span role="img" aria-label={markLabel} data-mark={mark} className="flex">
          <StatusMark mark={mark} size="md" />
        </span>
        <span data-testid="tile-problem-headline">{headline}</span>
      </p>
      {children}
      <div className="flex flex-wrap justify-center gap-2">{actions}</div>
    </div>
  );
}

/** A body's action: the primary is filled, the rest outlined. A dimmed action stays focusable
 *  and says why in its title. */
export function TileProblemButton({
  primary = false,
  dimmed,
  onClick,
  children,
}: {
  primary?: boolean;
  /** Why the action can't run now; set, it is dimmed and does nothing. */
  dimmed?: string | true;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      size="sm"
      variant={primary ? "default" : "outline"}
      data-primary={primary ? "true" : undefined}
      aria-disabled={dimmed ? "true" : undefined}
      title={typeof dimmed === "string" ? dimmed : undefined}
      className={dimmed ? "cursor-default opacity-50" : undefined}
      onClick={() => {
        if (!dimmed) onClick?.();
      }}
    >
      {children}
    </Button>
  );
}

/** A session's last lines, as a body quotes them. */
export function TileProblemLastLines({
  lines,
  testId,
  greyed = false,
}: {
  lines: readonly string[];
  testId: string;
  greyed?: boolean;
}) {
  return (
    <pre
      data-testid={testId}
      data-greyed={greyed ? "true" : undefined}
      className={`max-h-40 w-full max-w-xl overflow-auto rounded border bg-muted/40 px-3 py-2 font-mono text-xs ${
        greyed ? "opacity-50" : "text-foreground"
      }`}
    >
      {lines.join("\n")}
    </pre>
  );
}
