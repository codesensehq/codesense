// SPDX-License-Identifier: MIT
/**
 * The workspace view's Workspaces section: this context's workspaces as one tree, workspaces
 * only, each with its child workspaces under it, any depth. The workspace you're in is
 * highlighted, and its parents carry a trail down to it, so where you are reads at a glance.
 * Another context's workspaces are reached through the switcher, not listed here. The rows are
 * the Workspaces list's own, so they keep its marks, menus, renames and drags.
 */
import { Plus, Search } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useContextGit } from "@/features/git-sync/store/use-context-git-store";
import { newNamedWorkspace } from "@/features/viewer/lib/named-workspaces-app";
import { newWorkspaceLabel } from "@/features/viewer/lib/terminal-column";
import { useOpensInBottom } from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import { useOrgStore } from "@/shared/stores/org-store";

import { repoKeyOf } from "../lib/workspace-group-migration";
import { workspaceRepoOf, type RepoRoot, type WorkspaceFolders } from "../lib/workspace-folder";
import {
  ChangeCount,
  moveInTree,
  typesAhead,
  useRovingTree,
  WorkspacesList,
} from "./workspaces-list";

export function WorkspacesTree({ teamKey }: { teamKey: string }) {
  const orgs = useOrgStore((s) => s.orgs);
  const current = repoKeyOf(teamKey);
  const roots = useMemo<RepoRoot[]>(
    () => orgs.map((o) => ({ key: o.slug, root: o.org_root })),
    [orgs],
  );
  const [query, setQuery] = useState("");
  // A workspace belongs here when its folder is in this context's repo, or in none.
  const holds = useCallback(
    (ws: WorkspaceFolders) => workspaceRepoOf(ws, roots, current) === current,
    [roots, current],
  );
  const part = useMemo(() => ({ query, current: true, holds }), [query, holds]);
  // This context's changed files, rolled up beside the search; each row counts its own.
  const changes = useContextGit(teamKey).changes.length;
  const treeEl = useRef<HTMLDivElement>(null);
  const searchEl = useRef<HTMLInputElement>(null);
  useRovingTree(treeEl);
  const newLabel = newWorkspaceLabel(useOpensInBottom());
  return (
    <div
      data-testid="workspaces-list"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        // ⌘F (Ctrl+F elsewhere) inside the tree goes to its search.
        if (e.key.toLowerCase() === "f" && hasMod(e) && !e.altKey && !e.shiftKey) {
          e.preventDefault();
          searchEl.current?.focus();
          searchEl.current?.select();
        }
      }}
    >
      <div className="flex shrink-0 items-center gap-1 px-2 pb-1">
        <label className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-border px-2 text-xs">
          <Search size={12} aria-hidden className="shrink-0 text-muted-foreground" />
          <input
            ref={searchEl}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder="Find a workspace"
            aria-label="Find a workspace"
            className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground"
          />
          <span className="shrink-0">
            <ChangeCount count={changes} />
          </span>
        </label>
        <Button
          size="xs"
          variant="outline"
          title={newLabel}
          aria-label={newLabel}
          data-testid="nav-new-workspace"
          onClick={() => withErrorToast(newNamedWorkspace(teamKey), "Couldn't make a workspace: ")}
        >
          <Plus />
        </Button>
      </div>
      <div
        ref={treeEl}
        role="tree"
        aria-label="Workspaces"
        onKeyDown={(e) => {
          // Typing on a row starts a search.
          if (typesAhead(e)) {
            e.preventDefault();
            setQuery((q) => q + e.key);
            searchEl.current?.focus();
            return;
          }
          moveInTree(e);
        }}
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2"
      >
        <WorkspacesList teamKey={teamKey} part={part} />
      </div>
    </div>
  );
}
