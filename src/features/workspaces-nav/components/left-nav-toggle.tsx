// SPDX-License-Identifier: MIT
import { useRef, type KeyboardEvent } from "react";

import { Badge } from "@/components/ui/badge";
import { useInboxWaiting } from "@/features/shell/lib/inbox-waiting";
import { cn } from "@/lib/utils";

import { LEFT_NAV_VIEWS, type LeftNavView } from "../lib/left-nav-view";

/**
 * The left nav's switch: Agents, Context or Workspaces, one radio group (arrow keys move and
 * choose). Agents carries the Inbox's needs-you count, so it shows from any view.
 */
export function LeftNavToggle({
  view,
  onChange,
}: {
  view: LeftNavView;
  onChange: (view: LeftNavView) => void;
}) {
  const waiting = useInboxWaiting(true);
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
        aria-label="Nav: Agents, Context or Workspaces"
        data-testid="left-nav-toggle"
        className="grid w-full grid-cols-3 gap-0.5 rounded-md bg-muted/60 p-0.5 text-[11px]"
        onKeyDown={onKeyDown}
      >
        {LEFT_NAV_VIEWS.map(({ id, label }, i) => {
          const on = id === view;
          const count = id === "agents" && waiting ? waiting : 0;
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
                "flex h-6 min-w-0 items-center justify-center gap-1 rounded px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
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
