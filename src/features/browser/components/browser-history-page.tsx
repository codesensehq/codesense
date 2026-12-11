// SPDX-License-Identifier: MIT
/**
 * The Browser's History, as a page in a tile (⌘Y or the ⋯ menu of a Browser tab): every page the
 * tabs loaded, by day, newest first. Search filters by title and address; a click opens the page in
 * the tab History came from. The person deletes one entry, the last hour, today, the last 7 days or
 * everything; agents only read it (records gate), and a page an agent drove shows that agent.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Bot, Globe, Search, Trash2, X } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import { usePresenceRoster } from "@/features/presence/hooks/use-presence-roster";
import type { Roster } from "@/features/presence/lib/presence-roster";
import { AgentFaceView } from "@/features/viewer/components/agent-identity";

import {
  DELETE_RANGE_LABELS,
  groupByDay,
  idsInRange,
  searchHistory,
  type DeleteRange,
} from "../lib/browser-history-view";
import {
  forgetHistory,
  refreshHistory,
  useBrowserLibrary,
  useBrowserLibrarySync,
} from "../lib/browser-library";
import { openFromHistory } from "../lib/browser-open";
import { shownUrl } from "../lib/browser-suggest";

const RANGES: DeleteRange[] = ["hour", "today", "week", "all"];

type Persona = Roster["presence"][number]["item"]["persona"];

/** Every role's persona in the roster, by role key: the agent a history entry names. */
function personasOf(roster: Roster): Map<string, Persona> {
  const out = new Map<string, Persona>();
  type Node = { role: { key: string }; item: { persona: Persona }; children?: Node[] };
  const walk = (node: Node) => {
    out.set(node.role.key, node.item.persona);
    for (const child of node.children ?? []) walk(child);
  };
  for (const group of roster.groups) for (const lead of group.leads) walk(lead as Node);
  for (const entry of roster.presence) out.set(entry.role.key, entry.item.persona);
  return out;
}

/** The mark of who opened an entry: the agent's face (or a robot when it has gone), else a globe. */
function VisitMark({
  by,
  personas,
}: {
  by: string | null;
  personas: Map<string, Persona>;
}): ReactNode {
  if (!by) return <Globe size={13} className="shrink-0 text-muted-foreground" />;
  const persona = personas.get(by);
  return (
    <span
      data-history-by={by}
      title={`Opened by ${persona?.name ?? by}`}
      aria-label={`Opened by ${persona?.name ?? by}`}
      className="flex shrink-0"
    >
      {persona ? (
        <AgentFaceView face={persona.face} size={14} />
      ) : (
        <Bot size={13} className="text-muted-foreground" />
      )}
    </span>
  );
}

export function BrowserHistoryPage() {
  useBrowserLibrarySync();
  const org = useBrowserLibrary((s) => s.org);
  const history = useBrowserLibrary((s) => s.history);
  const [query, setQuery] = useState("");
  const { roster } = usePresenceRoster();
  const personas = useMemo(() => personasOf(roster), [roster]);
  useEffect(() => {
    void refreshHistory();
  }, [org]);
  const days = useMemo(() => groupByDay(searchHistory(history, query)), [history, query]);
  const time = (ms: number) =>
    new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  return (
    <div data-browser-history="" className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-2">
        <div className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/60 px-2 focus-within:ring-1 focus-within:ring-ring">
          <Search size={12} className="shrink-0 text-muted-foreground" />
          <input
            aria-label="Search history"
            placeholder="Search history"
            className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={history.length === 0}
              className="flex h-6 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground disabled:opacity-40"
            >
              <Trash2 size={12} />
              Delete…
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {RANGES.map((range) => (
              <DropdownMenuItem
                key={range}
                data-history-delete={range}
                onSelect={() => void forgetHistory(idsInRange(history, range))}
              >
                {DELETE_RANGE_LABELS[range]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {!org ? (
          <p className="p-4 text-center text-xs text-muted-foreground">
            History is kept per organisation. Pick one to see it.
          </p>
        ) : days.length === 0 ? (
          <p className="p-4 text-center text-xs text-muted-foreground">
            {query ? "No pages match." : "Pages you open in a Browser tab show here."}
          </p>
        ) : (
          days.map((day) => (
            <section key={day.day} className="mb-3">
              <h3 className="sticky top-0 bg-background py-1 text-[11px] font-semibold text-muted-foreground">
                {day.label}
              </h3>
              <ul>
                {day.entries.map((entry) => (
                  <li
                    key={entry.id}
                    data-history-entry={entry.id}
                    className="group flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-foreground/[0.05]"
                  >
                    <span className="w-14 shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      {time(entry.lastVisitedAt)}
                    </span>
                    <VisitMark by={entry.by} personas={personas} />
                    <button
                      type="button"
                      title={entry.url}
                      className="flex min-w-0 flex-1 items-baseline gap-2 text-left text-xs"
                      onClick={() => openFromHistory(entry.url)}
                    >
                      <span className="truncate">{entry.title || shownUrl(entry.url)}</span>
                      <span className="truncate text-[11px] text-muted-foreground">
                        {shownUrl(entry.url)}
                      </span>
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${entry.title || entry.url} from history`}
                      title="Delete from history"
                      className="invisible flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-foreground/[0.08] hover:text-foreground group-hover:visible"
                      onClick={() => void forgetHistory([entry.id])}
                    >
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}
