// SPDX-License-Identifier: MIT
import { useEffect, useId, useRef, useState } from "react";
import { Lock, Plus } from "lucide-react";

import { InfoTip, TooltipProvider } from "@/components/ui/tooltip";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import {
  takeNewMenuRequest,
  useNewDocHost,
  useNewMenuRequest,
  type NewDocTarget,
} from "@/features/dashboard/lib/new-doc-host";
import { filterNewPicks, NEW_OTHER, type NewPick } from "@/features/dashboard/lib/new-doc-types";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

/**
 * The + in the Context tree header: opens the New menu for the team's tree. The menu names the
 * folder a pick lands in ("New in ‹folder›"), lists the types, the Folder row and Other file…, and
 * filters them as you type. ↑↓ move, ↩ picks. The footer's Only me toggle creates the file in your
 * private space. A folder that can't take files says why on the first line, and the rows are
 * disabled behind a lock.
 */
export function NewMenuButton({ teamKey }: { teamKey: string }) {
  const host = useNewDocHost(teamKey);
  const [open, setOpen] = useState(false);
  const keystroke = useEffectiveShortcut("nav.new-in-context");
  const tip = `New${keystroke ? ` (${formatKeystrokeDisplay(keystroke)})` : ""}`;
  // ⌥⌘N asks; this header takes it once.
  useEffect(
    () =>
      useNewMenuRequest.subscribe((s) => {
        if (s.request && takeNewMenuRequest(teamKey)) setOpen(true);
      }),
    [teamKey],
  );
  return (
    <TooltipProvider>
      <Popover open={open} onOpenChange={setOpen}>
        <InfoTip label={tip}>
          <PopoverAnchor asChild>
            <button
              type="button"
              data-testid="nav-new-button"
              aria-label="New"
              aria-haspopup="dialog"
              aria-expanded={open}
              disabled={!host}
              onClick={() => setOpen((o) => !o)}
              className={cn(
                "inline-flex size-[22px] flex-none items-center justify-center rounded-md border text-foreground",
                "border-[color-mix(in_srgb,var(--foreground)_14%,transparent)] transition-colors hover:bg-[color-mix(in_srgb,var(--foreground)_7%,transparent)]",
                "focus-visible:outline-none focus-visible:ring-[1.5px] focus-visible:ring-ring disabled:opacity-50",
                open && "bg-[color-mix(in_srgb,var(--foreground)_10%,transparent)]",
              )}
            >
              <Plus size={13} aria-hidden />
            </button>
          </PopoverAnchor>
        </InfoTip>
        <PopoverContent
          side="bottom"
          align="end"
          sideOffset={6}
          className="w-64 gap-0 rounded-md border border-border p-1 text-xs shadow-[0_6px_18px_rgba(0,0,0,.2)] ring-0"
          data-testid="nav-new-menu"
          aria-label="New"
        >
          {host && <NewMenuBody teamKey={teamKey} onDone={() => setOpen(false)} />}
        </PopoverContent>
      </Popover>
    </TooltipProvider>
  );
}

function NewMenuBody({ teamKey, onDone }: { teamKey: string; onDone: () => void }) {
  const host = useNewDocHost(teamKey)!;
  // The folder as it is when the menu opens.
  const [target] = useState<NewDocTarget>(() => host.target());
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const [onlyMe, setOnlyMe] = useState(host.onlyMeDefault);
  const listId = useId();
  const picks = filterNewPicks(filter);
  const disabled = target.readOnly !== null;
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const pick = (p: NewPick) => {
    if (disabled) return;
    onDone();
    host.create(p, { dir: target.dir, onlyMe });
  };
  const at = Math.min(active, Math.max(picks.length - 1, 0));
  return (
    <div className="flex flex-col gap-0.5">
      <p className="flex items-center gap-1.5 px-2 pt-1 pb-0.5 text-muted-foreground">
        {target.readOnly ? (
          <>
            <Lock size={12} aria-hidden /> {target.readOnly}
          </>
        ) : (
          <>
            New in <span className="truncate font-medium text-foreground">{target.label}</span>
          </>
        )}
      </p>
      <input
        ref={input}
        type="text"
        role="combobox"
        aria-label="Filter types"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={picks[at] ? `${listId}-${picks[at].id}` : undefined}
        placeholder="Type to filter"
        value={filter}
        spellCheck={false}
        autoComplete="off"
        className="mx-1 mb-0.5 rounded-sm bg-transparent px-1 py-0.5 outline-none ring-1 ring-border focus:ring-ring"
        onChange={(e) => {
          setFilter(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const n = picks.length;
            if (n) setActive((at + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
          } else if (e.key === "Enter") {
            e.preventDefault();
            const chosen = picks[at] ?? (filter.trim() ? NEW_OTHER : undefined);
            if (chosen) pick(chosen);
          }
        }}
      />
      <div id={listId} role="listbox" aria-label="What to create" className="flex flex-col gap-0.5">
        {picks.map((p, i) => (
          <button
            key={p.id}
            id={`${listId}-${p.id}`}
            type="button"
            role="option"
            aria-selected={i === at}
            aria-disabled={disabled || undefined}
            data-testid={`nav-new-${p.id}`}
            tabIndex={-1}
            onMouseEnter={() => setActive(i)}
            onClick={() => pick(p)}
            className={cn(
              "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left outline-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50",
              i === at && "bg-foreground/5",
            )}
          >
            <p.icon size={14} className="flex-none text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{p.label}</span>
            {"extension" in p && (
              <span className="flex-none text-[11px] text-muted-foreground">{p.extension}</span>
            )}
            {disabled && <Lock size={11} className="flex-none text-muted-foreground" aria-hidden />}
          </button>
        ))}
        {picks.length === 0 && (
          <p className="px-2 py-1.5 text-muted-foreground" data-testid="nav-new-no-match">
            No type matches “{filter.trim()}” ·{" "}
            <button
              type="button"
              className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:text-foreground"
              onClick={() => pick(NEW_OTHER)}
            >
              {NEW_OTHER.label}
            </button>
          </p>
        )}
      </div>
      <label className="mt-0.5 flex items-center gap-2 border-t border-border px-2 pt-1.5 pb-1 text-muted-foreground">
        <input
          type="checkbox"
          data-testid="nav-new-only-me"
          checked={onlyMe}
          onChange={(e) => setOnlyMe(e.target.checked)}
        />
        <span>
          Only me
          {onlyMe && (
            <span className="ml-1.5" data-testid="nav-new-only-you">
              · Only you
            </span>
          )}
          {onlyMe && host.onlyMeOffFor && (
            <span className="block text-[11px]">
              Private items are off for {host.onlyMeOffFor}, so it won't apply there.
            </span>
          )}
        </span>
      </label>
    </div>
  );
}
