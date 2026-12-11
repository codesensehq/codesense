// SPDX-License-Identifier: MIT
/**
 * The Browser's History, as a page in a tile (⌘Y or the ⋯ menu of a Browser tab): every page the
 * tabs loaded, by day, newest first. Search filters by title and address; a click opens the page in
 * the tab History came from. The person deletes one entry, the last hour, today, the last 7 days or
 * everything; agents only read it (records gate), and a page an agent drove shows that agent.
 */
import { useEffect, useMemo, useState } from "react";
import { Bot, Globe, Search, Trash2, X } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

import {
  DELETE_RANGE_LABELS,
  groupByDay,
  idsInRange,
  searchHistory,
  type DeleteRange,
} from "../lib/browser-history-view";
import { forgetHistory, refreshHistory, useBrowserLibrary, useBrowserLibrarySync } from "../lib/browser-library";
import { openFromHistory } from "../lib/browser-open";
import { shownUrl } from "../lib/browser-suggest";

const RANGES: DeleteRange[] = ["hour", "today", "week", "all"];

export function BrowserHistoryPage() {
  useBrowserLibrarySync();
  const org = useBrowserLibrary((s) => s.org);
  const history = useBrowserLibrary((s) => s.history);
  const [query, setQuery] = useState("");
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
                    {entry.by ? (
                      <Bot size={13} aria-label={`Opened by ${entry.by}`} className="shrink-0 text-muted-foreground" />
                    ) : (
                      <Globe size={13} className="shrink-0 text-muted-foreground" />
                    )}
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
