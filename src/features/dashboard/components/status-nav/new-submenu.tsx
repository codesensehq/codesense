// SPDX-License-Identifier: MIT
import { useState } from "react";
import { FilePlus, Lock } from "lucide-react";

import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { PositionedSubmenu } from "@/shared/components/positioned-context-menu";
import { readOnlyReason } from "@/features/dashboard/lib/new-doc-names";
import { NEW_PICKS, type NewPick } from "@/features/dashboard/lib/new-doc-types";

/**
 * A row's right-click New ▸: the same list as the Context header's +, in the folder the row is in
 * (a folder row's own). A folder that can't take files says why on the first line, and the items
 * are disabled behind a lock.
 */
export function NewSubmenu({
  folderLabel,
  dir,
  onlyMeDefault,
  onPick,
}: {
  /** The folder's name, for the heading. */
  folderLabel: string;
  /** The folder, when known now, for the read-only check. */
  dir: string;
  /** Only me starts on: the tree shows a Private source. */
  onlyMeDefault: boolean;
  onPick: (pick: NewPick, opts: { onlyMe: boolean }) => void;
}) {
  const reason = readOnlyReason(dir);
  const [onlyMe, setOnlyMe] = useState(onlyMeDefault);
  return (
    <PositionedSubmenu
      label={
        <span className="flex items-center gap-2" data-testid="nav-menu-new">
          <FilePlus size={14} className="flex-shrink-0" />
          New
        </span>
      }
      contentClassName="min-w-56"
    >
      <div
        className="flex items-center gap-1.5 px-2 py-1 text-xs text-muted-foreground"
        data-testid="nav-menu-new-heading"
      >
        {reason ? (
          <>
            <Lock size={12} aria-hidden />
            {reason}
          </>
        ) : (
          <>New in {folderLabel}</>
        )}
      </div>
      {NEW_PICKS.map((pick) => (
        <DropdownMenuItem
          key={pick.id}
          className="gap-2"
          data-testid={`nav-menu-new-${pick.id}`}
          disabled={!!reason}
          onSelect={() => onPick(pick, { onlyMe })}
        >
          <pick.icon className="size-3.5 text-muted-foreground" aria-hidden />
          <span className="flex-1">{pick.label}</span>
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuCheckboxItem
        checked={onlyMe}
        disabled={!!reason}
        data-testid="nav-menu-new-only-me"
        onSelect={(e) => e.preventDefault()}
        onCheckedChange={setOnlyMe}
      >
        Only me{onlyMe ? " · Only you" : ""}
      </DropdownMenuCheckboxItem>
    </PositionedSubmenu>
  );
}
