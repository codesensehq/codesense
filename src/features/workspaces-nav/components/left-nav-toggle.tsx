// SPDX-License-Identifier: MIT
import { useRef, type KeyboardEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { useTeamAgentCounts } from "@/features/viewer/hooks/use-team-agents";
import { cn } from "@/lib/utils";

import { LEFT_NAV_VIEWS, type LeftNavView } from "../lib/left-nav-view";

/** The switch's track, and a segment on it, off and on: main's workspace pills in the title bar
 *  wear exactly these, so the two read as one kind of control. */
export const SWITCH_TRACK = "gap-0.5 rounded-md bg-muted/60 p-0.5 text-[11px]";
export const SWITCH_SEGMENT = "h-6 rounded px-1";
export const SWITCH_SEGMENT_ON = "bg-background font-medium text-foreground shadow-sm";
export const SWITCH_SEGMENT_OFF = "text-muted-foreground hover:text-foreground";

/**
 * The left nav's switch: Context, Agents or Workspaces, one radio group (arrow keys move and
 * choose). Agents carries how many of the open context repo's live agents need you, the same
 * count as the Live agents tab inside it, so it shows from any view. Inbox mail is not counted
 * here: the Inbox pin and the title bar carry that.
 */
export function LeftNavToggle({
  teamKey,
  view,
  onChange,
}: {
  /** The open context repo, whose live agents the Agents badge counts. */
  teamKey: string;
  view: LeftNavView;
  onChange: (view: LeftNavView) => void;
}) {
  const { needsYou } = useTeamAgentCounts(teamKey);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const at = LEFT_NAV_VIEWS.findIndex((v) => v.id === view);
    const next = (at + step + LEFT_NAV_VIEWS.length) % LEFT_NAV_VIEWS.length;
    onChange(LEFT_NAV_VIEWS[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div className="shrink-0 px-2 pt-1.5 pb-1">
      <div
        role="radiogroup"
        aria-label="Nav: Context, Agents or Workspaces"
        data-testid="left-nav-toggle"
        className={cn("grid w-full grid-cols-3", SWITCH_TRACK)}
        onKeyDown={onKeyDown}
      >
        {LEFT_NAV_VIEWS.map(({ id, label }, i) => {
          const on = id === view;
          const count = id === "agents" ? needsYou : 0;
          return (
            <button
              key={id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={on ? 0 : -1}
              data-nav-view={id}
              aria-label={count ? `${label}, ${count} need you` : label}
              className={cn(
                "flex min-w-0 items-center justify-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                SWITCH_SEGMENT,
                on ? SWITCH_SEGMENT_ON : SWITCH_SEGMENT_OFF,
              )}
              onClick={() => onChange(id)}
            >
              <span className="truncate">{label}</span>
              {count > 0 && (
                <Badge tone="needs" aria-hidden="true" className="h-3.5 min-w-3.5 px-1 text-[10px]">
                  {count}
                </Badge>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
