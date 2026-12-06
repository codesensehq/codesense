// SPDX-License-Identifier: MIT
import { useEffect, useRef } from "react";

import { FileKindIcon, fileKindOf } from "@/shared/lib/icons/file-kind";
import {
  commitInlineRename,
  endInlineRename,
  setInlineDraft,
  useInlineRename,
} from "@/features/dashboard/lib/new-doc-flow";
import { baseOf } from "@/features/dashboard/lib/new-doc-names";

import { NAV_ROW_CLASS } from "./rows";

/** How long after the field comes up a blur is the doc's opening, not the person's. */
const SETTLE_MS = 600;

/**
 * The tree row of a new file or folder while it is named: the item's icon and a field holding the
 * starting name with its base name selected. Enter, Tab or clicking away keeps the name; Esc keeps
 * the starting one. A name that can't be kept shows its reason under the field, which stays open.
 */
export function InlineRenameRow() {
  const cur = useInlineRename((s) => s.current);
  const input = useRef<HTMLInputElement>(null);
  // When the field came up: the doc opening beside it moves focus to its tab, which is not the
  // person leaving, so for a moment the field takes focus back unless the person clicked away.
  const since = useRef(0);
  // Which row's field is up, so a new one selects again and a re-render does not.
  const path = cur?.path;
  useEffect(() => {
    const el = input.current;
    if (!el || !path) return;
    since.current = Date.now();
    let away = false;
    const clickedAway = (e: Event) => {
      if (e.target !== el) away = true;
    };
    document.addEventListener("pointerdown", clickedAway, true);
    const take = () => {
      if (away || document.activeElement === el) return;
      el.focus();
    };
    el.focus();
    // A row drawn again keeps what was typed, and selects the base name only when nothing was.
    if (el.value === useInlineRename.getState().current?.startName)
      el.setSelectionRange(0, baseOf(el.value).length);
    el.scrollIntoView?.({ block: "nearest" });
    const timer = setInterval(take, 50);
    const stop = setTimeout(() => clearInterval(timer), SETTLE_MS);
    return () => {
      document.removeEventListener("pointerdown", clickedAway, true);
      clearInterval(timer);
      clearTimeout(stop);
    };
  }, [path]);
  if (!cur) return null;
  const errorId = "nav-new-error";
  return (
    <div
      role="listitem"
      data-filepath={cur.path}
      data-testid="nav-inline-rename"
      className={`relative ${NAV_ROW_CLASS}`}
    >
      <FileKindIcon kind={cur.isDir ? "folder" : fileKindOf(cur.path)} className="cs-nav-ink" />
      <input
        ref={input}
        type="text"
        aria-label={cur.isDir ? "Folder name" : "File name"}
        aria-invalid={cur.error ? true : undefined}
        aria-describedby={cur.error ? errorId : undefined}
        value={cur.draft}
        disabled={cur.busy}
        spellCheck={false}
        autoComplete="off"
        className="min-w-0 flex-1 rounded-sm bg-background px-1 text-[12.5px] outline-none ring-1 ring-ring aria-[invalid=true]:ring-destructive"
        onChange={(e) => setInlineDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Tab") {
            e.preventDefault();
            void commitInlineRename(e.currentTarget.value, "key");
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            endInlineRename();
          }
        }}
        onBlur={(e) => {
          const el = e.currentTarget;
          if (Date.now() - since.current < SETTLE_MS && el.value === cur.startName) {
            requestAnimationFrame(() => {
              if (!useInlineRename.getState().current) return;
              el.focus();
              el.setSelectionRange(0, baseOf(el.value).length);
            });
            return;
          }
          // A row already ended (Enter, Esc) has no field left to keep.
          if (useInlineRename.getState().current)
            void commitInlineRename(e.currentTarget.value, "blur");
        }}
      />
      {cur.error && (
        <p
          id={errorId}
          role="alert"
          className="absolute top-full left-6 z-10 mt-0.5 rounded-md border border-border bg-popover px-2 py-1 text-xs text-destructive shadow-md"
        >
          {cur.error}
        </p>
      )}
    </div>
  );
}
