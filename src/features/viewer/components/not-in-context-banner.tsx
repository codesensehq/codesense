// SPDX-License-Identifier: MIT
/**
 * A file that isn't in any context the app reads (opened from Finder, a drop, Recent): every file
 * viewer shows the same banner over it, "Not in your context", with one action, **Add to context**.
 * That copies the file into a team's content folder the person picks (`ingestFileUnique`, a
 * `-2` suffix on a name clash), says where it went, and turns the tile into the copy, so the file
 * then lives in one place. HTML shows as source until it's added, so none of its scripts run; a
 * type the app can't show from outside says so in place of a viewer, instead of a broken one.
 */
import { useEffect, useState, type ReactNode } from "react";
import { FileWarning } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ingestFileUnique } from "@/features/dashboard/lib/structural-ops";
import { openFileInTiles } from "@/features/viewer/lib/tile-key-actions";
import { basename, relative } from "@/shared/lib/path";
import { buildTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { CodeFileViewer } from "@/features/viewer/components/code-file-viewer";
import { extensionOf, getViewerFileType } from "@/shared/lib/viewer-file-type";
import { useOrgStore } from "@/shared/stores/org-store";
import { postStatusLine } from "@/shared/stores/status-line-store";
import { fileInContext } from "@/tauri/commands";

const NO_TEAMS: readonly string[] = [];

/** How a file outside every context shows: in its own viewer (text, and images and PDF, which run
 *  nothing), as source (HTML, whose scripts never run until it's added), or not until it's added
 *  (SVG, which can run script, Word and Excel). The backend serves images and PDF to the app's
 *  own viewer alone (`PERSON_OPEN_TYPES` in `commands/frames.rs`). */
export function outsideView(path: string): "viewer" | "source" | "none" {
  switch (getViewerFileType(path)) {
    case "markdown":
    case "code":
    case "excalidraw":
    case "pdf":
      return "viewer";
    case "image":
      return extensionOf(path) === "svg" ? "none" : "viewer";
    case "html":
      return "source";
    default:
      return "none";
  }
}

/** Whether `path` is in a context: null while it is being checked. */
export function useFileInContext(path: string | null): boolean | null {
  const [state, setState] = useState<{ path: string; inside: boolean } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void fileInContext(path)
      .catch(() => true)
      .then((inside) => {
        if (live) setState({ path, inside });
      });
    return () => {
      live = false;
    };
  }, [path]);
  return path && state?.path === path ? state.inside : null;
}

/** Copies `path` into `team`'s content folder and answers where it went, or why it didn't. */
export async function addToContext(
  path: string,
  org: { slug: string; org_root: string },
  team: string,
): Promise<{ ok: true; path: string; shown: string } | { ok: false; error: string }> {
  const dir = pathToTeamContentDirSync(org.org_root, team);
  const result = await ingestFileUnique(path, dir, basename(path));
  if (!result.ok) return { ok: false, error: result.error };
  if (!result.path) return { ok: false, error: "The file wasn't copied" };
  return { ok: true, path: result.path, shown: `${team}/${relative(dir, result.path)}` };
}

/** The banner over a file outside every context, with Add to context. `tileKey` names the tile
 *  the copy takes the place of; without one the copy opens in a tile of its own. */
export function NotInContextBanner({
  filePath,
  tileKey,
  scopeId,
  note,
}: {
  filePath: string;
  tileKey?: string;
  scopeId?: string;
  /** Why the file shows as it does, after the path. */
  note?: string;
}) {
  const org = useOrgStore((s) => s.orgs.find((o) => o.slug === s.activeOrgSlug) ?? null);
  const shown = useOrgStore((s) =>
    s.activeOrgSlug ? (s.shownTeamsByOrgSlug[s.activeOrgSlug] ?? NO_TEAMS) : NO_TEAMS,
  );
  const activeTeam = useOrgStore((s) => s.activeTeamName);
  // The teams the nav shows, else the active one.
  const teams = shown.length > 0 ? shown : activeTeam ? [activeTeam] : NO_TEAMS;
  const [busy, setBusy] = useState(false);
  const add = async (team: string) => {
    if (!org) return;
    setBusy(true);
    const result = await addToContext(filePath, org, team);
    setBusy(false);
    if (!result.ok) {
      postStatusLine({
        text: `Couldn't add ${basename(filePath)}: ${result.error}`,
        kind: "info",
      });
      return;
    }
    postStatusLine({ text: `Added to ${result.shown}`, kind: "info" });
    openFileInTiles(scopeId ?? buildTeamKey(org.slug, team), result.path, undefined, {
      ...(tileKey ? { replace: tileKey } : {}),
    });
  };
  return (
    <div
      data-not-in-context=""
      role="status"
      className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-muted/50 px-3 text-xs"
    >
      <FileWarning size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="font-medium">Not in your context</span>
      <span className="min-w-0 truncate text-muted-foreground" title={filePath}>
        {filePath}
      </span>
      {note && <span className="shrink-0 text-muted-foreground">{note}</span>}
      <span className="ml-auto" />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            disabled={!org || teams.length === 0 || busy}
            className="h-6 shrink-0 rounded-md bg-primary px-2 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {busy ? "Adding…" : "Add to context"}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel className="text-xs">Copy into a team&apos;s content</DropdownMenuLabel>
          {teams.map((team) => (
            <DropdownMenuItem key={team} data-add-to-team={team} onSelect={() => void add(team)}>
              {team}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** A file tile's body with the banner over it when its file is outside every context. A type the
 *  app can't preview from there shows why, in place of its viewer. */
export function OutsideContextFrame({
  filePath,
  tileKey,
  scopeId,
  children,
}: {
  filePath: string;
  tileKey: string;
  scopeId?: string;
  children: ReactNode;
}) {
  const inside = useFileInContext(filePath);
  if (inside !== false) return <>{children}</>;
  const view = outsideView(filePath);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <NotInContextBanner
        filePath={filePath}
        tileKey={tileKey}
        scopeId={scopeId}
        note={view === "source" ? "Add to context to render" : undefined}
      />
      {view === "viewer" ? (
        <div className="relative min-h-0 flex-1">{children}</div>
      ) : view === "source" ? (
        <div data-not-in-context-source="" className="relative min-h-0 flex-1">
          <CodeFileViewer filePath={filePath} teamContentPath="" />
        </div>
      ) : (
        <div
          data-not-in-context-no-preview=""
          className="flex min-h-0 flex-1 items-center justify-center px-8 text-center text-sm text-muted-foreground"
        >
          Add to context to view {basename(filePath)}.
        </div>
      )}
    </div>
  );
}
