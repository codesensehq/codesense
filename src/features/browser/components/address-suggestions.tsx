// SPDX-License-Identifier: MIT
/**
 * The suggestions under the address field while the person types (B19): bookmarks, then history,
 * then "Search for …", each with what matched in bold. The arrows move the pick; the field keeps
 * the keyboard.
 */
import { Fragment } from "react";
import { Clock, Search, Star } from "lucide-react";

import { cn } from "@/lib/utils";

import { shownUrl, type Ranges, type Suggestion } from "../lib/browser-suggest";

/** `text` with the `ranges` in bold. */
function Bolded({ text, ranges }: { text: string; ranges: Ranges }) {
  const parts: { text: string; bold: boolean }[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    if (s > at) parts.push({ text: text.slice(at, s), bold: false });
    parts.push({ text: text.slice(s, e), bold: true });
    at = e;
  }
  if (at < text.length) parts.push({ text: text.slice(at), bold: false });
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>{p.bold ? <b className="font-semibold">{p.text}</b> : p.text}</Fragment>
      ))}
    </>
  );
}

export function AddressSuggestions({
  suggestions,
  picked,
  onPick,
}: {
  suggestions: readonly Suggestion[];
  picked: number;
  onPick(s: Suggestion): void;
}) {
  if (suggestions.length === 0) return null;
  return (
    <ul
      role="listbox"
      aria-label="Suggestions"
      data-browser-suggestions=""
      className="absolute left-0 right-0 top-7 z-50 overflow-hidden rounded-md border border-border bg-popover py-1 text-xs shadow-lg"
    >
      {suggestions.map((s, i) => (
        <li
          key={s.kind === "search" ? "search" : `${s.kind}:${s.url}`}
          role="option"
          aria-selected={i === picked}
          className={cn(
            "flex cursor-default items-center gap-2 px-2 py-1",
            i === picked && "bg-accent text-accent-foreground",
          )}
          // Picked on press, before the field's blur closes the list.
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(s);
          }}
        >
          {s.kind === "search" ? (
            <>
              <Search size={12} className="shrink-0 text-muted-foreground" />
              <span className="truncate">
                Search for <b className="font-semibold">{s.text}</b>
              </span>
            </>
          ) : (
            <>
              {s.kind === "bookmark" ? (
                <Star size={12} className="shrink-0 text-warning-ink" />
              ) : (
                <Clock size={12} className="shrink-0 text-muted-foreground" />
              )}
              <span className="min-w-0 truncate">
                <Bolded
                  text={s.title || shownUrl(s.url)}
                  ranges={s.title ? s.titleRanges : s.urlRanges}
                />
              </span>
              <span className="min-w-0 shrink truncate text-[11px] text-muted-foreground">
                <Bolded text={shownUrl(s.url)} ranges={s.urlRanges} />
              </span>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}
