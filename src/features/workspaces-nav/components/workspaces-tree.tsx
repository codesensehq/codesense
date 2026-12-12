// SPDX-License-Identifier: MIT
/**
 * The workspace view's Workspaces section: every workspace as one tree, workspaces only. All
 * workspaces holds each context repo (its root workspace), and each repo its workspaces and
 * their children, any depth. The workspace you're in is highlighted, and the rows above it
 * carry a trail down to it, so where you are in the project reads at a glance. Selecting
 * another workspace switches to it, switching team when it is another repo's. Each repo's rows
 * are the Workspaces list's own, so they keep its marks, menus, renames and drags.
 */
import { ChevronRight, Plus, Search, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";
import { newNamedWorkspace } from "@/features/viewer/lib/named-workspaces-app";
import { newWorkspaceLabel } from "@/features/viewer/lib/terminal-column";
import { useOpensInBottom } from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import { buildTeamKey } from "@/shared/lib/team-key";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import { useOrgStore } from "@/shared/stores/org-store";
import type { Org } from "@/shared/types/domain";

import { repoKeyOf } from "../lib/workspace-group-migration";
import {
  folderToLink,
  workspaceRepoOf,
  type RepoRoot,
  type WorkspaceFolders,
} from "../lib/workspace-folder";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { setNamedWorkspaceFolder, useNamedWorkspaces } from "@/shared/stores/named-workspaces";
import { NAV_ROW } from "./nav-row";
import {
  ChangeCount,
  moveInTree,
  typesAhead,
  useRovingTree,
  WorkspacesList,
} from "./workspaces-list";
import { useContextGit } from "@/features/git-sync/store/use-context-git-store";

/** One context repo as the tree shows it. */
interface RepoItem {
  key: string;
  name: string;
  /** The team whose workspaces the repo's rows read: the window's own team for its repo, else
   *  the team last used there, else its first. */
  teamKey: string;
}

/** The context repos the tree lists: every org not turned off, the window's first. */
export function reposOf(
  orgs: readonly Org[],
  disabled: readonly string[],
  lastTeam: Readonly<Record<string, string>>,
  teamKey: string,
): RepoItem[] {
  const current = repoKeyOf(teamKey);
  const items: RepoItem[] = [];
  for (const org of orgs) {
    if (disabled.includes(org.slug) && org.slug !== current) continue;
    const team =
      lastTeam[org.slug] && org.teams.some((t) => t.name === lastTeam[org.slug])
        ? lastTeam[org.slug]
        : (org.teams.find((t) => !t.archived)?.name ?? null);
    items.push({
      key: org.slug,
      name: org.display_name || org.slug,
      teamKey: org.slug === current ? teamKey : buildTeamKey(org.slug, team),
    });
  }
  items.sort((a, b) => Number(b.key === current) - Number(a.key === current));
  return items;
}

/** The first letter of a repo's name, on its mark. */
const initialOf = (name: string) => name.trim().charAt(0).toUpperCase() || "?";

/** Links each workspace saved before folder links existed to the folder it already mirrors
 *  (`folderToLink`): once, since a link, or an unlink, is kept and never redone. */
function useLinkMirroredFolders(orgs: readonly Org[]): void {
  const named = useNamedWorkspaces();
  const teamRoots = useMemo(
    () =>
      orgs.flatMap((o) =>
        o.org_root ? o.teams.map((t) => pathToTeamContentDirSync(o.org_root, t.name)) : [],
      ),
    [orgs],
  );
  useEffect(() => {
    for (const n of named) {
      const folder = folderToLink(n, teamRoots);
      if (folder) setNamedWorkspaceFolder(n.id, folder);
    }
  }, [named, teamRoots]);
}

export function WorkspacesTree({ teamKey }: { teamKey: string }) {
  const orgs = useOrgStore((s) => s.orgs);
  useLinkMirroredFolders(orgs);
  const disabled = useOrgStore((s) => s.disabledOrgSlugs);
  const lastTeam = useOrgStore((s) => s.lastTeamByOrgSlug);
  const repos = useMemo(
    () => reposOf(orgs, disabled, lastTeam, teamKey),
    [orgs, disabled, lastTeam, teamKey],
  );
  const current = repoKeyOf(teamKey);
  const roots = useMemo<RepoRoot[]>(
    () => orgs.map((o) => ({ key: o.slug, root: o.org_root })),
    [orgs],
  );
  const [query, setQuery] = useState("");
  const [allOpen, setAllOpen] = useState(true);
  const treeEl = useRef<HTMLDivElement>(null);
  const searchEl = useRef<HTMLInputElement>(null);
  useRovingTree(treeEl);
  const newLabel = newWorkspaceLabel(useOpensInBottom());
  const searching = query.trim() !== "";
  const reposLabel = `${repos.length} context repo${repos.length === 1 ? "" : "s"}`;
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
        <div role="treeitem" aria-expanded={allOpen || searching} aria-label="All workspaces">
          <div data-tree-root="" className={cn(NAV_ROW, "cs-workspace-trail")}>
            <button
              type="button"
              data-tree-nav=""
              aria-label={`All workspaces, ${reposLabel}, contains the workspace you are in`}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
              onClick={() => setAllOpen(!allOpen)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight") setAllOpen(true);
                else if (e.key === "ArrowLeft") setAllOpen(false);
              }}
            >
              <ChevronRight
                size={12}
                aria-hidden
                className={cn(
                  "shrink-0 text-primary transition-transform",
                  (allOpen || searching) && "rotate-90",
                )}
              />
              <Users size={12} aria-hidden className="shrink-0 text-primary" />
              <span className="truncate">All workspaces</span>
            </button>
            <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
              {reposLabel}
            </span>
          </div>
          {(allOpen || searching) && (
            <div role="group" aria-label="Context repos">
              {repos.map((repo) => (
                <RepoBranch
                  key={repo.key}
                  repo={repo}
                  current={repo.key === current}
                  fallback={current}
                  roots={roots}
                  query={query}
                />
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** A context repo's row, opening to its workspaces. The window's repo starts open. */
function RepoBranch({
  repo,
  current,
  fallback,
  roots,
  query,
}: {
  repo: RepoItem;
  current: boolean;
  /** The repo a workspace whose folder is in none of them belongs to. */
  fallback: string;
  roots: readonly RepoRoot[];
  query: string;
}) {
  const [open, setOpen] = useState(current);
  const searching = query.trim() !== "";
  const expanded = open || searching;
  const holds = useCallback(
    (ws: WorkspaceFolders) => workspaceRepoOf(ws, roots, fallback) === repo.key,
    [roots, fallback, repo.key],
  );
  const part = useMemo(() => ({ query, current, holds }), [query, current, holds]);
  // The team's changed files, rolled up on its row: only the repo the window shows has them read.
  const changes = useContextGit(repo.teamKey).changes.length;
  return (
    <div role="treeitem" aria-expanded={expanded} aria-label={repo.name}>
      <div
        data-repo-row={repo.key}
        className={cn(NAV_ROW, "pl-3.5", current && "cs-workspace-trail")}
      >
        <button
          type="button"
          data-tree-nav=""
          title={`${repo.name}: the context repo's root workspace`}
          aria-label={current ? `${repo.name}, contains the workspace you are in` : repo.name}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
          onClick={() => setOpen(!open)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") setOpen(true);
            else if (e.key === "ArrowLeft") setOpen(false);
          }}
        >
          <ChevronRight
            size={12}
            aria-hidden
            className={cn(
              "shrink-0 text-muted-foreground transition-transform",
              current && "text-primary",
              expanded && "rotate-90",
            )}
          />
          <span
            aria-hidden
            className="grid size-4 shrink-0 place-items-center rounded bg-primary text-[9px] font-bold text-primary-foreground"
          >
            {initialOf(repo.name)}
          </span>
          <span className="truncate">{repo.name}</span>
        </button>
        {current && (
          <span className="ml-auto shrink-0 text-xs">
            <ChangeCount count={changes} />
          </span>
        )}
      </div>
      {expanded && (
        <div className="pl-3">
          <WorkspacesList teamKey={repo.teamKey} part={part} />
        </div>
      )}
    </div>
  );
}
