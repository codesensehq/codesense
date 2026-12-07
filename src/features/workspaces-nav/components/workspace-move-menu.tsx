// SPDX-License-Identifier: MIT
/**
 * The row menu's "Move into ▸": every workspace as a tree, with a search, minus the row itself
 * and what sits under it. Choosing one nests the row there; "Move to top level" takes it out.
 */
import { Layers, Search } from "lucide-react";
import { useState } from "react";

import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { moveTargetsOf, type WorkspaceNode } from "../lib/workspace-list-model";
import { indentLevel } from "../lib/workspace-parents";

export function MoveIntoMenu({
  workspaceId,
  name,
  tree,
  onMove,
}: {
  workspaceId: string;
  name: string;
  tree: readonly WorkspaceNode[];
  /** Nests the workspace under `parentId`. */
  onMove: (parentId: string) => void;
}) {
  const [query, setQuery] = useState("");
  return (
    <DropdownMenuSub onOpenChange={(open) => open || setQuery("")}>
      <DropdownMenuSubTrigger data-testid="workspace-move-into">Move into</DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-h-80 w-60 overflow-y-auto">
        <label className="mx-1 mb-1 flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-xs">
          <Search size={12} aria-hidden className="shrink-0 text-muted-foreground" />
          <input
            type="search"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            // The menu's own keys (type-ahead, arrows between items) would take the typing.
            onKeyDown={(e) => {
              if (e.key !== "Escape" && e.key !== "ArrowDown") e.stopPropagation();
            }}
            placeholder="Find a workspace"
            aria-label={`Move ${name} into`}
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
        </label>
        <MoveTargets workspaceId={workspaceId} tree={tree} query={query} onMove={onMove} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function MoveTargets({
  workspaceId,
  tree,
  query,
  onMove,
}: {
  workspaceId: string;
  tree: readonly WorkspaceNode[];
  query: string;
  onMove: (parentId: string) => void;
}) {
  const targets = moveTargetsOf(tree, workspaceId, query);
  if (targets.length === 0)
    return (
      <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
        {query.trim() ? "No workspace matches" : "No other workspace to move into"}
      </p>
    );
  return (
    <>
      {targets.map((target) => (
        <DropdownMenuItem
          key={target.id}
          data-move-target={target.id}
          onSelect={() => onMove(target.id)}
          style={{ paddingLeft: 8 + indentLevel(target.depth) * 12 }}
        >
          <Layers size={12} aria-hidden className={cn("shrink-0 text-muted-foreground")} />
          <span className="truncate">{target.name}</span>
        </DropdownMenuItem>
      ))}
    </>
  );
}
