// SPDX-License-Identifier: MIT
/**
 * The left nav's Agents section: two tabs, Agent management (the saved agents, unchanged) and
 * Live agents (the running sessions). Both are always available, even with nothing in them, and
 * each is its own list. Both stay mounted and the other hides with CSS, so a switch keeps scroll
 * and folds.
 */
import { useRef, type KeyboardEvent } from "react";

import { LiveAgents } from "@/features/agents-live/components/live-agents";
import { Badge } from "@/components/ui/badge";
import { useTeamAgentCounts } from "@/features/viewer/hooks/use-team-agents";
import { cn } from "@/lib/utils";

import { useAgentsNavTabStore, type AgentsNavTab } from "../lib/agents-nav-tab";
import { NavAgentsView } from "./nav-agents-view";

const TABS: readonly { id: AgentsNavTab; label: string }[] = [
  { id: "management", label: "Agent management" },
  { id: "live", label: "Live agents" },
];

export function NavAgentsSection({ teamKey }: { teamKey: string }) {
  const tab = useAgentsNavTabStore((s) => s.tab);
  const { needsYou } = useTeamAgentCounts(teamKey);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const choose = (next: AgentsNavTab) => useAgentsNavTabStore.setState({ tab: next });
  const onKeyDown = (event: KeyboardEvent) => {
    const at = TABS.findIndex((t) => t.id === tab);
    const to = {
      ArrowRight: (at + 1) % TABS.length,
      ArrowLeft: (at - 1 + TABS.length) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    choose(TABS[to].id);
    refs.current[to]?.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="nav-agents-section">
      <div
        role="tablist"
        aria-label="Agents"
        className="flex shrink-0 gap-3 border-b border-border px-2 text-xs"
        onKeyDown={onKeyDown}
      >
        {TABS.map(({ id, label }, i) => {
          const on = id === tab;
          const count = id === "live" ? needsYou : 0;
          return (
            <button
              key={id}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`agents-tab-${id}`}
              aria-selected={on}
              aria-controls={`agents-pane-${id}`}
              aria-label={count > 0 ? `${label}, ${count} need you` : label}
              tabIndex={on ? 0 : -1}
              className={cn(
                "-mb-px flex h-7 items-center gap-1 border-b-2 px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                on
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
              onClick={() => choose(id)}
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
      {TABS.map(({ id }) => (
        <div
          key={id}
          role="tabpanel"
          id={`agents-pane-${id}`}
          aria-labelledby={`agents-tab-${id}`}
          data-agents-pane={id}
          hidden={id !== tab}
          className="flex min-h-0 flex-1 flex-col pt-1.5"
        >
          {id === "management" ? (
            <NavAgentsView />
          ) : (
            <LiveAgents teamKey={teamKey} density="nav" active={id === tab} />
          )}
        </div>
      ))}
    </div>
  );
}
