// SPDX-License-Identifier: MIT
import { useEffect, useRef, type ReactNode } from "react";

import { Segmented } from "@/components/ui/segmented";
import { MarkdownRedlineViewer } from "@/features/git-sync/components/markdown-redline-viewer";
import { ExcalidrawViewer } from "@/features/dashboard/components/excalidraw-viewer";
import { renderViewer } from "@/shared/lib/render-viewer";
import { basename } from "@/shared/lib/path";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { buildTeamKey, getActiveTeamKey } from "@/shared/lib/team-key";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";
import { ScopedPortal } from "@/shared/lib/warm-scopes";
import { queryShown } from "@/shared/lib/warm-scopes/hidden-team";
import { useOrgStore } from "@/shared/stores/org-store";
import { tileBodyKinds } from "@/features/shell/components/tile-body-kinds";

import {
  openQuickView,
  quickViewTargetHeld,
  setQuickViewMode,
  usePeekedTileKey,
  useQuickViewFull,
  useQuickViewTarget,
  type QuickViewFile,
  type QuickViewTile,
} from "../lib/quick-view-store";
import { fileTileKeyOf, onScreenCellHolding } from "../lib/tile-key-actions";
import { KIND_ICONS } from "./tile-tab-bar";
import { QuickViewFrame } from "./quick-view-frame";
import { tabFaceOfKey } from "./tile-tab-faces";

/**
 * The quick view: one sheet beside the left column for looking at a thing without opening it.
 * Its header names the thing, with Open (into the focused group), or Go to tile when a tile
 * already holds it, and Close; Esc closes it and ↵ goes to it. Mounted once; `peek` fills it.
 */
export function QuickView() {
  const target = useQuickViewTarget();
  // An agent's frame is the Agents list's, which holds its live row.
  if (!target || target.kind === "agent") return null;
  return target.kind === "tile" ? (
    <QuickViewSheet key={target.key} target={target} {...tileSubject(target)} />
  ) : (
    <FileSheet key={`${target.org}/${target.team}:${target.path}`} file={target} />
  );
}

/** What the sheet shows of a thing: its name, a line under it, and its body. */
interface Subject {
  name: string;
  detail: string;
  /** The tile key it opens as, for its tab's icon; null when no tile can hold it. */
  tileKey: string | null;
  body: ReactNode;
  /** A control in the header, before Open: a changed file's Changes | File. */
  control?: ReactNode;
}

const SHOW_OPTIONS = [
  { value: "changes", label: "Changes" },
  { value: "file", label: "File" },
] as const;

/** A file, as its tile draws it, read-only, named by its path in its team; a changed file from
 *  the nav's Changes shows its Changes first. */
function FileSheet({ file }: { file: QuickViewFile }) {
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === file.org)?.org_root);
  const teamContentPath = orgRoot ? pathToTeamContentDirSync(orgRoot, file.team) : "";
  const shownPath = file.path.startsWith(`${teamContentPath}/`)
    ? file.path.slice(teamContentPath.length + 1)
    : file.path;
  return (
    <QuickViewSheet
      target={file}
      // Its Files row, when one shows it: the arrow points there.
      anchor={queryShown<HTMLElement>(`[data-filepath="${CSS.escape(file.path)}"]`)}
      name={basename(file.path)}
      detail={shownPath}
      tileKey={fileTileKeyOf(buildTeamKey(file.org, file.team), file.path)}
      control={
        file.changes && (
          <Segmented
            aria-label="Show"
            value={file.mode ?? "changes"}
            onValueChange={setQuickViewMode}
            options={SHOW_OPTIONS}
          />
        )
      }
      body={
        teamContentPath &&
        orgRoot &&
        (file.changes && file.mode !== "file" ? (
          // The tile's own Changes, the redline its Changes draws, for a file of any type.
          <MarkdownRedlineViewer
            orgRoot={orgRoot}
            absPath={file.path}
            teamKey={buildTeamKey(file.org, file.team)}
            teamContentPath={teamContentPath}
            navRepoPath={file.changes}
            active
          />
        ) : (
          <FileBody file={file} teamContentPath={teamContentPath} />
        ))
      }
    />
  );
}

/** A built-in, drawn by its tile body (`tileBodyKinds`), as it shows in a tile. */
function tileSubject(tile: QuickViewTile): Subject {
  return {
    name: tile.label,
    detail: "Built-in",
    tileKey: tile.key,
    body: <TileBody tile={tile} />,
  };
}

/** A file or a built-in in the frame: Open (or Go to tile) puts it in the focused group. */
function QuickViewSheet({
  target,
  name,
  detail,
  tileKey,
  body,
  control,
  anchor,
}: Subject & { target: QuickViewFile | QuickViewTile; anchor?: HTMLElement | null }) {
  const full = useQuickViewFull();
  // Already in a tile: going there brings it forward rather than opening it.
  const open = quickViewTargetHeld(target) === true;
  const face = tileKey ? tabFaceOfKey(tileKey) : null;
  const Icon = KIND_ICONS[face?.kind ?? "file"];
  const primary = open ? "Go to tile" : "Open";
  return (
    <QuickViewFrame
      anchor={anchor}
      name={name}
      detail={detail}
      actions={control}
      icon={face?.icon ?? <Icon size={16} className="shrink-0 text-muted-foreground" />}
      pill="Preview"
      primary={primary}
      onPrimary={() => openQuickView()}
      note={
        full ? (
          <span role="alert" className="text-foreground">
            Every group is full. Close a tab to open it.
          </span>
        ) : open ? (
          "Go to tile brings its tile forward"
        ) : (
          "Open puts it in a tile in the focused group"
        )
      }
    >
      {body}
    </QuickViewFrame>
  );
}

/** The file as its tile draws it, read-only: the tiles' own per-type viewers. */
function FileBody({ file, teamContentPath }: { file: QuickViewFile; teamContentPath: string }) {
  const common = {
    filePath: file.path,
    hostTeamKey: buildTeamKey(file.org, file.team),
    teamContentPath,
  };
  if (getViewerFileType(file.path) === "excalidraw") {
    return <ExcalidrawViewer {...common} readOnly />;
  }
  return renderViewer(common, file.hash ? { pendingHash: file.hash } : {});
}

const noLoadingReport = () => {};

/** A built-in as its tile draws it, placed in the team on screen. */
function TileBody({ tile }: { tile: QuickViewTile }) {
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === s.activeOrgSlug)?.org_root);
  const org = useOrgStore((s) => s.activeOrgSlug);
  const teamName = useOrgStore((s) => s.activeTeamName);
  const team = org && teamName ? { org, team: teamName } : null;
  const kind = tileBodyKinds.find((k) => k.matches(tile.key));
  if (!kind || !orgRoot) return null;
  return (
    <kind.Body
      tileKey={tile.key}
      context={{ visible: true, reportLoading: noLoadingReport }}
      place={{ orgRoot, team }}
    />
  );
}

/** How long a peeked thing's tile keeps its outline. */
const OUTLINE_MS = 1200;

/**
 * While the quick view shows a thing a tile here already holds, that tile's group gets a brief
 * outline, so "Go to tile" has a place to point at. One overlay for every surface that peeks: it
 * follows the store's target (`usePeekedTileKey`), not any one list.
 */
export function PeekedTileOutline() {
  const key = usePeekedTileKey();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outline = ref.current;
    if (!outline) return;
    const scope = getActiveTeamKey();
    const cell = key && scope ? onScreenCellHolding(scope, key) : null;
    const group = cell ? queryShown(`[data-tile-cell="${CSS.escape(cell)}"]`) : null;
    if (!group) {
      outline.style.opacity = "0";
      return;
    }
    const box = group.getBoundingClientRect();
    Object.assign(outline.style, {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      opacity: "1",
    });
    const fade = setTimeout(() => (outline.style.opacity = "0"), OUTLINE_MS);
    return () => clearTimeout(fade);
  }, [key]);
  return (
    <ScopedPortal container={document.body}>
      <div
        ref={ref}
        aria-hidden
        data-testid="peeked-tile-outline"
        className="pointer-events-none fixed z-30 rounded-lg ring-2 ring-ring transition-opacity duration-300"
        style={{ opacity: 0 }}
      />
    </ScopedPortal>
  );
}
