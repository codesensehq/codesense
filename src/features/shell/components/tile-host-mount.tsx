// SPDX-License-Identifier: MIT
/**
 * The one place the tile host mounts in the app. With the tiles flag off it renders nothing and
 * the team view is today's. With it on the terminal section (`global-cli.tsx`) lays the host
 * over its area, on the active team's foreground tree: a `doc:` leaf is an `HtmlViewer` whose
 * frame loads once, and a workspace leaf is the workspace's terminal body, so the host owns every
 * terminal and none gets a second xterm.
 *
 * Bodies come from the kinds below: the doc bodies (an HTML file's frame, a markdown file's
 * viewer) and the content kinds of `tileBodyKinds` (a dashboard, a story page, a diff, Notes, the
 * Inbox, an agent), and a shell's. A terminal moved into a tile (a bare tab id, or an `agent:` key
 * through its agent body) is its one pane, `TerminalTabBody`, attached to the same PTY. A
 * workspace leaf's id is a bare id too, so it is matched first, by the workspaces the window has:
 * it never reads as a tab id. A workspace leaf stays in today's team view unless the mount is
 * told to host workspace leaves (`workspaceLeaves`); then its body is the workspace's terminal
 * body, in the host.
 *
 * A doc key names its org, so a doc body resolves its file against that org's root, and two
 * orgs' trees that each hold a team of one name show two docs. A content body keeps the place it
 * first mounts in: the org root and team on screen then (`TilePlace`), so a story page reads
 * that team's stories and a built-in dashboard that team's panes. Either way a team or org switch
 * never re-renders or reloads a body. While the active team or its org root is unknown the host
 * stays mounted with no tree, so every kept body stays mounted, hidden.
 *
 * Each tile-ref body sits in its tile's tab frame, whose bar shows for one tab or five. The
 * window keeps each cell's tabs (`use-cell-tabs.ts`); until a tab is placed into a cell, each
 * holds one.
 *
 * Each frame sits in its tile's size provider, so a body and its bar read their tile's size class
 * from the host's rect. The host draws the 250 px floor: the smallest tile folds to a rail, and
 * the nav stays as the person left it. With no team grid drawn the host draws the rails; while the
 * grid is drawn the floor solves over its width and the grid draws the rails under its own
 * dividers.
 */
import { OutsideContextFrame } from "@/features/viewer/components/not-in-context-banner";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  HtmlViewer,
  type DocBadge,
  type FrameShortcutHandler,
} from "@/features/dashboard/components/html-viewer";
import { ExcalidrawViewer } from "@/features/dashboard/components/excalidraw-viewer";
import { ImageViewer } from "@/features/dashboard/components/image-viewer";
import { useTeamPipelineRepoPath } from "@/shared/hooks/use-team-pipeline-repo-path";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { StoryAwareMarkdown } from "@/features/dashboard/components/story-aware-markdown";
import { AgentTileStopHost } from "@/features/viewer/components/agent-tile-parts";
import { FileTileEditor } from "@/features/viewer/components/file-tile-editor";
import { FileTileFooter } from "@/features/viewer/components/file-tile-footer";
import { FileTilePanels } from "@/features/viewer/components/file-tile-panels";
import { HtmlSourceIdentity } from "@/features/viewer/components/tile-tab-faces";
import {
  appTileNameOfKey,
  isReloadChord,
  reloadAppTile,
  useAppTileReloads,
} from "@/features/viewer/lib/app-tile-title";
import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";
import { DiffWorktreesProvider } from "@/features/viewer/components/diff-worktrees";
import { NotFoundBody } from "@/features/viewer/components/not-found-tile";
import { renderShowingElsewhere } from "@/features/viewer/components/showing-elsewhere";
import { usePinnedEdge } from "@/features/shell/lib/pinned-edge-store";
import { useBarDocked, useRightBarDock } from "@/features/shell/lib/right-bar-dock";
import { useTileKeepAliveCap } from "@/features/shell/lib/use-tile-keep-alive-cap";
import { ViewProblemLayer } from "@/features/viewer/components/view-failed-body";
import { EndedShellBody, useShellGone } from "@/features/viewer/components/ended-shell-body";
import {
  TerminalTabBody,
  WorkspaceLeafBody,
} from "@/features/viewer/components/workspace-terminal-panels";
import {
  TerminalShownElsewhere,
  terminalSkeleton,
} from "@/features/viewer/components/terminal-shown-elsewhere";
import { StoryWorkspaceHeader } from "@/features/viewer/components/workspace-header";
import { useGroupLocked } from "@/features/viewer/lib/tile-group-names";
import { restoreMinimizedGroups } from "@/features/viewer/lib/tile-key-actions";
import { closedVersionOf, subscribeClosed } from "@/shared/stores/layout-store-client";
import { WorkspaceTileTabBar } from "@/features/viewer/components/workspace-tile-tab-bar";
import { switcherTileOf } from "@/features/viewer/lib/switcher-tile";
import { useEmptyWorkspaceTileClose } from "@/features/viewer/hooks/use-empty-workspace-tile-close";
import { useTiledTerminalReconcile } from "@/features/viewer/hooks/use-tiled-terminal-reconcile";
import { useSessionTeamKey } from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import {
  isExcalidrawFile,
  isImageFile,
  isMarkdownFile,
  useTileDocFile,
} from "@/features/viewer/lib/tile-doc-file";
import { isRightSlot } from "@/features/viewer/lib/terminal-column";
import { useTileFileChange } from "@/features/viewer/lib/tile-file-change";
import { MarkdownRedlineViewer } from "@/features/git-sync/components/markdown-redline-viewer";
import { scopeNameOf } from "@/shared/lib/scope-name";
import { renderViewer } from "@/shared/lib/render-viewer";
import { getViewerFileType } from "@/shared/lib/viewer-file-type";
import { renderFileAppViewer } from "@/features/viewer/components/lazy-file-viewers";
import {
  setTileFileEditing,
  toggleTileFileMode,
  useTileFileEditing,
  type FileCopy,
} from "@/features/viewer/lib/tile-file-edit";
import { CodeTileBody } from "@/features/viewer/components/code-tile-body";
import { fileAppOf } from "@/shared/tiling/file-app";
import { isViewToggleChord } from "@/features/viewer/components/worktree-editor/worktree-view-mode";
import { FileCopyContext, useFileCopy } from "@/features/viewer/lib/tile-file-copy";
import { useFrameFocusesTile } from "@/features/viewer/lib/tile-file-focus";
import { setTileFilePanel } from "@/features/viewer/lib/tile-file-panels";
import {
  CellRailFace,
  CellRailName,
  cellOf,
  TileFocusFrame,
  TileTabFrame,
  useTileLeading,
  TileTabsContext,
  type TileTabsView,
} from "@/features/viewer/components/tile-tab-frame";
import {
  publishTileArrangement,
  tileGridWidth,
  useTileGridDrawn,
} from "@/features/viewer/lib/tile-arrangement";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useTilesFlag } from "@/features/shell/lib/use-tiles-flag";
import { useNotFound } from "@/shared/stores/not-found-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { focusOfTeam, useTileFocus } from "@/shared/stores/tile-focus";
import { tileViewOf, useTileExpand } from "@/shared/stores/tile-expand";
import { tileViewZoomOf } from "@/shared/tiling/tile-view-zoom";
import type { MosaicNode } from "@/shared/tiling/mosaic-tree";
import { focusTileCell, restoreTileView, tileNameOf } from "@/features/viewer/lib/tile-key-actions";
import {
  activeForegroundLayout,
  selectForegroundTileRoot,
  selectScopeTileRoot,
  useViewerStore,
} from "@/shared/stores/viewer-store";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";
import { useScopeActive } from "@/shared/lib/warm-scopes";
import { resizeTileSplit } from "@/features/viewer/lib/tile-key-actions";
import { feedTileFocus } from "@/features/viewer/lib/tile-focus-feed";
import {
  isWorkspaceScopeId,
  teamOfScope,
  type TileScopeId,
} from "@/features/viewer/lib/tile-scope";
import { inertUnderSheets } from "@/features/viewer/lib/tile-sheet-inert";
import { tilesLandmarkLabel } from "@/features/viewer/lib/tiles-landmark-label";
import { useViewProblem } from "@/features/viewer/lib/view-problem";
import {
  registerLandmark,
  registerLandmarkPart,
  useLandmark,
  type LandmarkStop,
} from "@/shared/tiling/landmarks";
import { HOST_DRAWS_WORKSPACE_LEAVES } from "@/shared/tiling/terminal-tile-window";
import type { SizesCommitCause } from "@/shared/tiling/tile-group";
import {
  TileActivity,
  TileHost,
  type TileBodyContext,
  type TileHostProps,
  type TileWidthFloor,
} from "@/shared/tiling/tile-host";
import { tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { tabsOf } from "@/shared/tiling/tile-tabs";
import { startBodyMovable } from "@/shared/windows/body-movable";
import { TILE_OWNER_GATE, useTileHostRef } from "@/shared/windows/tile-body-owner";
import { WINDOW_SHOWN } from "@/shared/windows/window-shown";
import { TileSizeProvider } from "@/shared/tiling/use-tile-size-class";

import { tileBodyKinds, type TileBodyKind, type TilePlace } from "./tile-body-kinds";
import { isExpandEscapeTarget } from "@/features/viewer/lib/tile-expand-escape";
import { TileDragLayer } from "./tile-drag-layer";
import { cancelTileDrag, startTileDrag } from "./tile-drop-handler";
import { DocBadgeContext, useCellTabs } from "./use-cell-tabs";

/** No pins: the window's own until the org root is known. */
const NO_PINS: ReadonlySet<string> = new Set();

/** A doc ref's org, team and path, or null for any other key and for one the group store's
 *  leaf-id grammar refuses. */
function docRef(key: string): { org: string; team: string; path: string } | null {
  const ref = tileRefOfKey(key);
  return ref?.kind === "file" ? ref : null;
}

/** The place on screen, read once by each content body as it mounts. */
const PlaceContext = createContext<TilePlace>({ orgRoot: "", team: null });

interface BodyKind {
  matches(key: string): boolean;
  Body(props: { tileKey: string; context: TileBodyContext }): ReactNode;
  skeleton: ReactNode;
}

const isHtml = (path: string) => /\.html?$/i.test(path);
/** A page inside an app package's `tiles/` folder (`crate::apps::view::app_tile`). */
const APP_TILE_PATH = /[\\/]content[\\/]apps[\\/][^\\/]+[\\/]tiles[\\/][^\\/]+\.html?$/i;
const isFileAppDocument = (path: string) => {
  const type = getViewerFileType(path);
  return type === "pdf" || type === "doc" || type === "sheet";
};

/** ⌘F pressed inside an HTML file's frame docks find under its tile's bar, as it does outside. */
const isFindKey = (key: KeyboardEventInit & { key: string }) =>
  hasMod(key) && !key.shiftKey && !key.altKey && key.key.toLowerCase() === "f";

/** Where an HTML file comes from ("team · org"), one muted line at the top of its body: the
 *  tile's own chrome (SV-TW-331), not the tab bar's, and dropped first in a narrow tile. */
function HtmlSourceLine({ tileKey }: { tileKey: string }) {
  const fit = useTabBarFit();
  const ref = tileRefOfKey(tileKey);
  // An app's tile is the app, not a file of a context repo: it shows no source line.
  if (!fit.folders || ref?.kind !== "file" || appTileNameOfKey(tileKey)) return null;
  return (
    <div
      data-tile-source-line=""
      className="flex h-6 min-w-0 shrink-0 items-center border-b border-border px-2 text-xs text-muted-foreground"
    >
      <HtmlSourceIdentity source={scopeNameOf(ref.org)} />
    </div>
  );
}

/** An HTML file's frame in its tile, or its source in the editor while the tile is in Source. A
 *  click inside the frame focuses the tile through the host, which hears the frame's focus as a
 *  message; ⇧⌘V inside it switches mode, as outside. A body that leaves takes its mode with it.
 *  Its source line (`HtmlSourceLine`) sits above the frame. */
function DocBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const file = useTileDocFile(tileKey);
  const report = useContext(DocBadgeContext);
  const onScreen = useContext(LeavesContext).teamKey;
  const hash = useTileFileHash(file?.filePath);
  const copy = useFileCopy();
  const editing = useTileFileEditing(tileKey, copy);
  // The frame follows its team's content changes, as a Markdown tile does: a file rewritten
  // outside the app moves the frame's `?v=`, and only that file's change does.
  const repoPath = useTeamPipelineRepoPath(null, file?.teamKey ?? "");
  const refreshKey = useFileRefreshStore((s) => s.contentRefreshKeys[repoPath] ?? 0);
  const changedPaths = useFileRefreshStore((s) => s.lastChangedContextFile[repoPath] ?? null);
  useEffect(() => () => setTileFileEditing(tileKey, false, copy), [tileKey, copy]);
  const [frame, setFrame] = useState<HTMLIFrameElement | null>(null);
  useFrameFocusesTile(frame, onScreen);
  // An app tile names its instance (AD-23) so its settings outlive the frame: the tile key and
  // the workspace it was opened in, read once. Interim: the host keeps one body per tile key,
  // so the same app tile shown in two workspaces shares the opening workspace's settings until
  // the workspace saved-state story keys bodies per workspace.
  const activeWorkspace = useViewerStore((s) => s.activeWorkspace?.[file?.teamKey ?? ""] ?? "none");
  const [openingWorkspace] = useState(activeWorkspace);
  const instanceId =
    file && APP_TILE_PATH.test(file.filePath) ? `${tileKey}@${openingWorkspace}` : undefined;
  // An app's tile reloads its page from the package on ⋯ → Reload or ⌘R: a new frame.
  const app = tileKindOf(tileKey) === "app";
  const reloads = useAppTileReloads(tileKey);
  const onBadge = useCallback(
    (badge: DocBadge | null) => report(tileKey, badge),
    [report, tileKey],
  );
  const onFrameShortcut = useCallback<FrameShortcutHandler>(
    (key) => {
      if (isViewToggleChord(key)) {
        void toggleTileFileMode(tileKey, copy);
        return true;
      }
      // ⌘R in an app's tile reloads it.
      if (app && isReloadChord(key)) {
        reloadAppTile(tileKey);
        return true;
      }
      if (!isFindKey(key)) return false;
      setTileFilePanel(tileKey, "find", true);
      return true;
    },
    [tileKey, copy, app],
  );
  if (!file) return null;
  return (
    <FileTilePanels tileKey={tileKey} file={file}>
      <div className="flex h-full min-h-0 flex-col">
        <HtmlSourceLine tileKey={tileKey} />
        <div className="relative min-h-0 flex-1">
          {editing ? (
            <ViewerPath filePath={file.filePath}>
              <FileTileEditor tileKey={tileKey} teamKey={file.teamKey} filePath={file.filePath} />
            </ViewerPath>
          ) : (
            <DocFrame
              // A new frame on Reload, and on a reopen: the keep-alive keeps a closed tile's
              // frame, and a file outside team content (an app in Private) has no change event,
              // so a reopen is when an edit made while it was closed is read.
              key={`${reloads}:${context.opens ?? 0}`}
              filePath={file.filePath}
              instanceId={instanceId}
              teamContentPath={file.teamContentPath}
              refreshKey={refreshKey}
              changedPaths={changedPaths}
              context={context}
              onBadge={onBadge}
              onFrameElement={setFrame}
              onFrameShortcut={onFrameShortcut}
              {...hash}
            />
          )}
        </div>
      </div>
    </FileTilePanels>
  );
}

/** The frame reloads when its own file changes: `HtmlViewer` moves its `?v=` when `changedPaths`
 *  names `filePath`, and holds it for any other change. */
const DocFrame = memo(function DocFrame({
  filePath,
  instanceId,
  teamContentPath,
  refreshKey,
  changedPaths,
  context,
  onBadge,
  onFrameElement,
  onFrameShortcut,
  pendingHash,
  onPendingHashConsumed,
}: {
  filePath: string;
  instanceId?: string;
  teamContentPath: string;
  refreshKey: number;
  changedPaths: Set<string> | null;
  context: TileBodyContext;
  onBadge(badge: DocBadge | null): void;
  onFrameElement(element: HTMLIFrameElement | null): void;
  onFrameShortcut: FrameShortcutHandler;
} & TileFileHash) {
  // A failed or stopped view shows its problem body over the frame; Reload remounts the frame.
  const view = useViewProblem(context.visible);
  return (
    <ViewerPath filePath={filePath}>
      <ViewProblemLayer problem={view.problem} filePath={filePath} onReload={view.reload}>
        <HtmlViewer
          key={view.attempt}
          filePath={filePath}
          instanceId={instanceId}
          teamContentPath={teamContentPath}
          refreshKey={refreshKey}
          changedPaths={changedPaths}
          visible={context.visible}
          onPageStart={() => context.reportLoading(true)}
          onPageLoad={() => context.reportLoading(false)}
          onBadge={onBadge}
          onDocProblem={view.onDocProblem}
          onDocLoaded={view.onDocLoaded}
          onDocStale={view.onDocStale}
          onFrameElement={onFrameElement}
          onFrameShortcut={onFrameShortcut}
          pendingHash={pendingHash}
          onPendingHashConsumed={onPendingHashConsumed}
        />
      </ViewProblemLayer>
    </ViewerPath>
  );
});

/** The anchor an open asked `filePath`'s tile to scroll to (`requestFileHash`, kept under the team
 *  whose tiles are on screen), and how its viewer says it scrolled there. */
type TileFileHash = { pendingHash: string | null; onPendingHashConsumed: () => void };
function useTileFileHash(filePath: string | undefined): TileFileHash {
  const onScreen = useContext(LeavesContext).teamKey;
  const pendingHash = useViewerStore((s) => {
    const request = onScreen ? s.fileHashRequests?.[onScreen] : undefined;
    return request && request.path === filePath ? request.hash : null;
  });
  // Read when called, so a team switch that keeps the body re-renders none of its viewer.
  const at = useRef({ onScreen, filePath });
  useEffect(() => {
    at.current = { onScreen, filePath };
  }, [onScreen, filePath]);
  const onPendingHashConsumed = useCallback(() => {
    const { onScreen: teamKey, filePath: path } = at.current;
    const request = teamKey ? useViewerStore.getState().fileHashRequests?.[teamKey] : undefined;
    if (teamKey && request && request.path === path)
      useViewerStore.getState().consumeFileHash(teamKey, request);
  }, []);
  return { pendingHash, onPendingHashConsumed };
}

/** A doc body's file as the viewer element names it (`[data-viewer-path]`), as a viewer tab's
 *  is: a move finds the frames the file's tile hosts by it (`frameOf`), to flush them first. */
function ViewerPath({ filePath, children }: { filePath: string; children: ReactNode }) {
  return (
    <div data-viewer-path={filePath} className="h-full w-full">
      {children}
    </div>
  );
}

/** A markdown file in its team's content, in the viewer an `.md` tab opens, or in its editor
 *  while the tile edits. A body that leaves takes its edit mode with it. Either doc body sits in
 *  its tile's panels: the Metadata band and the relate picker its tab's ⋯ opens. */
function MarkdownDocBody({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  const copy = useFileCopy();
  const editing = useTileFileEditing(tileKey, copy);
  const hash = useTileFileHash(file?.filePath);
  // The viewer follows its team's content changes, as the editor does: a file rewritten outside
  // the app shows its new text in place.
  const repoPath = useTeamPipelineRepoPath(null, file?.teamKey ?? "");
  const refreshKey = useFileRefreshStore((s) => s.contentRefreshKeys[repoPath] ?? 0);
  const changedPaths = useFileRefreshStore((s) => s.lastChangedContextFile[repoPath] ?? null);
  // Only this copy's edit mode goes: the file's other copy keeps its own.
  useEffect(() => () => setTileFileEditing(tileKey, false, copy), [tileKey, copy]);
  if (!file) return null;
  return (
    <FileTilePanels tileKey={tileKey} file={file}>
      <ViewerPath filePath={file.filePath}>
        {editing ? (
          <FileTileEditor tileKey={tileKey} teamKey={file.teamKey} filePath={file.filePath} />
        ) : (
          <StoryAwareMarkdown
            hostTeamKey={file.teamKey}
            filePath={file.filePath}
            teamContentPath={file.teamContentPath}
            refreshKey={refreshKey}
            changedPaths={changedPaths}
            {...hash}
          />
        )}
      </ViewerPath>
    </FileTilePanels>
  );
}

/** An image in its team's content, in the viewer an image tab opens: fitted to the tile, its
 *  aspect kept, never scaled up. */
export function ImageDocBody({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  if (!file) return null;
  return (
    <ViewerPath filePath={file.filePath}>
      <ImageViewer filePath={file.filePath} teamContentPath={file.teamContentPath} refreshKey={0} />
    </ViewerPath>
  );
}

/** A PDF, Word or Excel file: read only, in its own viewer inside the file frame. */
function FileAppDocBody({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  const type = file ? getViewerFileType(file.filePath) : null;
  if (!file || (type !== "pdf" && type !== "doc" && type !== "sheet")) return null;
  return (
    <ViewerPath filePath={file.filePath}>
      <FileTilePanels tileKey={tileKey} file={file}>
        {renderFileAppViewer(type, {
          filePath: file.filePath,
          teamContentPath: file.teamContentPath,
          tileKey,
        })}
      </FileTilePanels>
    </ViewerPath>
  );
}

/** An Excalidraw drawing in its team's content, on the canvas an `.excalidraw` tab opens: editable,
 *  saving back to the file. */
export function ExcalidrawDocBody({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  if (!file) return null;
  return (
    <ViewerPath filePath={file.filePath}>
      <FileTileFooter path={file.filePath}>
        <ExcalidrawViewer
          filePath={file.filePath}
          teamContentPath={file.teamContentPath}
          refreshKey={0}
        />
      </FileTileFooter>
    </ViewerPath>
  );
}

/** A changed file in its team's content as its Changes (the file against its baseline), in the
 *  redline the viewer tab's Changes draws, for a file of any type. */
function ChangeDocBody({
  tileKey,
  context,
  navRepoPath,
}: {
  tileKey: string;
  context: TileBodyContext;
  navRepoPath: string;
}) {
  const file = useTileDocFile(tileKey);
  const org = tileRefOfKey(tileKey);
  const orgRoot = useOrgStore((s) =>
    org?.kind === "file" || org?.kind === "path"
      ? (s.orgs.find((o) => o.slug === org.org)?.org_root ?? "")
      : "",
  );
  if (!file || !orgRoot) return null;
  return (
    <ViewerPath filePath={file.filePath}>
      <MarkdownRedlineViewer
        orgRoot={orgRoot}
        absPath={file.filePath}
        teamKey={file.teamKey}
        teamContentPath={file.teamContentPath}
        navRepoPath={navRepoPath}
        active={context.visible}
      />
    </ViewerPath>
  );
}

/** A file tile's body, or its Changes while the nav's Changes filter opened it as those. */
function changeAware(Body: BodyKind["Body"]): BodyKind["Body"] {
  return function ChangeAwareBody(props) {
    const navRepoPath = useTileFileChange(props.tileKey);
    return navRepoPath === null ? (
      <Body {...props} />
    ) : (
      <ChangeDocBody tileKey={props.tileKey} context={props.context} navRepoPath={navRepoPath} />
    );
  };
}

/** A code file in its team's content, or outside it, in the editor of a code tile. */
function CodeDocBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const file = useTileDocFile(tileKey);
  if (!file) return null;
  return (
    <ViewerPath filePath={file.filePath}>
      <OutsideContext tileKey={tileKey} filePath={file.filePath} scopeId={file.teamKey}>
        <CodeTileBody tileKey={tileKey} file={file} visible={context.visible} />
      </OutsideContext>
    </ViewerPath>
  );
}

/** A path tile's body under the "Not in your context" banner when its file is outside every
 *  context; a team content tile (`doc:`) is in one by its key. */
function OutsideContext(props: {
  tileKey: string;
  filePath: string;
  scopeId: string;
  children: ReactNode;
}) {
  if (docRef(props.tileKey)) return <>{props.children}</>;
  return <OutsideContextFrame {...props} />;
}

/** A file of a type with no tile body of its own, in its team's content, or any file outside it
 *  (`docpath:`, a source repo's or a worktree's): in the viewer the main viewer's tab draws,
 *  which reads it as that tab does. */
function OtherDocBody({ tileKey }: { tileKey: string }) {
  const file = useTileDocFile(tileKey);
  const hash = useTileFileHash(file?.filePath);
  if (!file) return null;
  return (
    <ViewerPath filePath={file.filePath}>
      <OutsideContext tileKey={tileKey} filePath={file.filePath} scopeId={file.teamKey}>
        {renderViewer(
          {
            filePath: file.filePath,
            hostTeamKey: file.teamKey,
            teamContentPath: file.teamContentPath,
          },
          hash,
        )}
      </OutsideContext>
    </ViewerPath>
  );
}

/** A content kind's body in the place on screen when it first mounted. */
function onFirstPlace(Body: TileBodyKind["Body"]): BodyKind["Body"] {
  const Pinned = memo(Body);
  return function FirstPlaceBody({ tileKey, context }) {
    const live = useContext(PlaceContext);
    const [place] = useState(live);
    return <Pinned tileKey={tileKey} context={context} place={place} />;
  };
}

const docSkeleton = <div data-tile-skeleton="doc" className="h-full w-full bg-muted/40" />;

/** A shell moved into a tile: its key is its tab id. It shows only a session of the team whose
 *  tree its tile was in when it first mounted with one (a team switch keeps it, hidden): a key in
 *  one team's tile never shows another team's terminal, and says where that one shows instead. A
 *  tile that mounted before its tree named a team takes the first one it names. Until the
 *  session's tab and the tile's team are known it shows the terminal skeleton, never nothing. An
 *  agent's body is its kind's (`tile-body-kinds.tsx`). */
function TerminalLeafBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const onScreen = useContext(LeavesContext).teamKey;
  const [tileTeam, setTileTeam] = useState(onScreen);
  if (tileTeam === null && onScreen !== null) setTileTeam(onScreen);
  const tabId = tileKey;
  const teamKey = useSessionTeamKey(tabId);
  const gone = useShellGone(tabId, !!teamKey);
  // A shell no workspace holds any more says it ended, with Restart and Close.
  if (gone && tileTeam) return <EndedShellBody teamKey={tileTeam} tabId={tabId} />;
  if (!teamKey || !tileTeam) return terminalSkeleton;
  if (teamKey !== tileTeam) return <TerminalShownElsewhere sessionId={tabId} />;
  return <TerminalTabBody teamKey={teamKey} tabId={tabId} context={context} />;
}

const KINDS: readonly BodyKind[] = [
  {
    // An app's tile: its page from its own package, never a file tile's.
    matches: (key) => tileKindOf(key) === "app",
    Body: DocBody,
    skeleton: docSkeleton,
  },
  {
    matches: (key) => isHtml(docRef(key)?.path ?? ""),
    Body: changeAware(DocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => isMarkdownFile(docRef(key)?.path ?? ""),
    Body: changeAware(MarkdownDocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => isImageFile(docRef(key)?.path ?? ""),
    Body: changeAware(ImageDocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => isExcalidrawFile(docRef(key)?.path ?? ""),
    Body: changeAware(ExcalidrawDocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => {
      const ref = tileRefOfKey(key);
      return (ref?.kind === "file" || ref?.kind === "path") && fileAppOf(ref.path)?.id === "code";
    },
    Body: changeAware(CodeDocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => isFileAppDocument(docRef(key)?.path ?? ""),
    Body: changeAware(FileAppDocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => docRef(key) !== null || tileKindOf(key) === "path",
    Body: changeAware(OtherDocBody),
    skeleton: docSkeleton,
  },
  {
    matches: (key) => tileKindOf(key) === "shell",
    Body: TerminalLeafBody,
    skeleton: terminalSkeleton,
  },
  ...tileBodyKinds.map((kind) => ({ ...kind, Body: onFirstPlace(kind.Body) })),
];

/** A workspace leaf's row, ahead of every other: a workspace id is a bare id, as a tab id is. */
const WORKSPACE_KIND: BodyKind = {
  matches: () => true,
  Body: function WorkspaceBody({ tileKey, context }) {
    const { teamKey } = useContext(LeavesContext);
    return teamKey ? (
      <WorkspaceLeafBody teamKey={teamKey} workspaceId={tileKey} context={context} />
    ) : null;
  },
  skeleton: terminalSkeleton,
};

/** A workspace leaf's bar, drawn in the frame of `frameKey`: its header, which spans this tile
 *  alone, then a tab per terminal of the workspace. */
function WorkspaceLeafTabBar({ workspaceId, frameKey }: { workspaceId: string; frameKey: string }) {
  const { teamKey } = useContext(LeavesContext);
  const leading = useTileLeading(frameKey);
  return teamKey ? (
    <>
      <WorkspaceLeafHeader teamKey={teamKey} workspaceId={workspaceId} frameKey={frameKey} />
      <WorkspaceTileTabBar teamKey={teamKey} workspaceId={workspaceId} leading={leading} />
    </>
  ) : null;
}

/** The workspace's header in the frame of `frameKey`, drawn in the frame of the cell's shown tab
 *  only, so it mounts once. It is the group's first chrome level (SV-TW-331): the name, –, the
 *  one expand / restore and ×, for every workspace kind. */
function WorkspaceLeafHeader({
  teamKey,
  workspaceId,
  frameKey,
}: {
  teamKey: string;
  workspaceId: string;
  frameKey: string;
}) {
  const { workspaceIds } = useContext(LeavesContext);
  const view = useContext(TileTabsContext);
  const locked = useGroupLocked(view?.scopeId, workspaceId);
  if (!view || tabsOf(view.cells, cellOf(view.cells, frameKey)).active !== frameKey) return null;
  const focused = view.focused && workspaceIds.has(view.focused) ? view.focused : null;
  return (
    <StoryWorkspaceHeader
      teamKey={teamKey}
      workspaceId={workspaceId}
      focusedWorkspace={focused}
      controls={{
        onMaximize: view.onMaximize && (() => view.onMaximize?.(workspaceId)),
        maximized: view.maximizedOf?.(workspaceId),
        canMaximize: view.canMaximize?.(workspaceId),
      }}
      // Its group's name and rename, from the same view every group's header reads.
      naming={{
        name: view.groupNameOf?.(workspaceId) ?? null,
        onRename: view.onRenameGroup && ((name) => view.onRenameGroup?.(workspaceId, name) ?? null),
        locked,
      }}
      // The header drags the workspace's whole tile, as its bar's empty part does.
      onDragPress={(e) =>
        void startTileDrag({
          teamKey,
          source: { kind: "tile", cell: workspaceId },
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          bar: null,
        })
      }
    />
  );
}

/** The workspace leaves of the window, and whether the host draws them. */
interface Leaves {
  teamKey: string | null;
  workspaceIds: ReadonlySet<string>;
  hosted: boolean;
}
const LeavesContext = createContext<Leaves>({
  teamKey: null,
  workspaceIds: new Set(),
  hosted: false,
});

/** A key's body kind; none for a workspace leaf the team view draws. */
function bodyKindOf(key: string, leaves: Leaves) {
  if (leaves.workspaceIds.has(key)) return leaves.hosted ? WORKSPACE_KIND : undefined;
  return KINDS.find((kind) => kind.matches(key));
}

/** A terminal's skeleton for a bare id, which may be a workspace or a tab: both are terminals. */
const renderSkeleton = (key: string) => KINDS.find((kind) => kind.matches(key))?.skeleton ?? null;

/** A tile-ref body in its tile's size provider and tab frame; a workspace leaf hosted here has its
 *  terminals' bar, and one the team view draws has no frame. A diff's frame holds its story's
 *  worktrees, for its body and its bar's picker. A pin's overlay has no tab bar: its key is not in
 *  the tree. */
function TabFrame({
  tileKey,
  overlay,
  children,
}: {
  tileKey: string;
  overlay: boolean;
  children: ReactNode;
}) {
  const leaves = useContext(LeavesContext);
  const view = useContext(TileTabsContext);
  const kind = bodyKindOf(tileKey, leaves);
  if (!kind) return <>{children}</>;
  // A tab joined to a workspace tile shows that tile's bar, its tab among the terminals'.
  const cell = view ? cellOf(view.cells, tileKey) : tileKey;
  const joined = cell !== tileKey && leaves.workspaceIds.has(cell);
  // A workspace tile's frame draws the focus edge and its terminals' tab bar. Hidden (another
  // tab of its cell, or out of the tree but kept), the whole workspace idles: its bar's and
  // panes' polls and renders stop, and its terminals park their output until it shows again.
  if (kind === WORKSPACE_KIND)
    return (
      <TileActivity>
        <TileSizeProvider tileKey={tileKey}>
          <TileFocusFrame
            tileKey={tileKey}
            bar={<WorkspaceLeafTabBar workspaceId={tileKey} frameKey={tileKey} />}
          >
            {children}
          </TileFocusFrame>
        </TileSizeProvider>
      </TileActivity>
    );
  return (
    <TileSizeProvider tileKey={tileKey}>
      <DiffWorktreesProvider tileKey={tileKey}>
        <TileTabFrame
          tileKey={tileKey}
          overlay={overlay}
          bar={joined ? <WorkspaceLeafTabBar workspaceId={cell} frameKey={tileKey} /> : undefined}
        >
          {children}
        </TileTabFrame>
      </DiffWorktreesProvider>
    </TileSizeProvider>
  );
}

/** The host's width floor for the team on screen. The tiles solve over the width they are drawn
 *  in, which no nav and no docked bar shares in any layout: the nav heads the viewer above the
 *  terminal section, or sits beside main's slot, and the bar docks beside the whole left column.
 *  So the host's own width (the team grid's while it is drawn) already leaves both out, and a nav
 *  or bar toggle only changes it. Tiles under the floor fold to rails: the nav and the bar are the
 *  person's, and nothing here writes them. While the team grid is drawn the grid draws the rails;
 *  otherwise the host does.
 *
 *  A host without the window's edge (the bottom area's) publishes nothing for the team's grid. */
function useTeamWidthFloor(teamKey: string | null, edge: boolean): TileWidthFloor | undefined {
  const gridDrawn = useTileGridDrawn(teamKey) && edge;
  useEffect(() => {
    if (!teamKey || !edge) return;
    return () => publishTileArrangement(teamKey, null);
  }, [teamKey, edge]);
  return useMemo<TileWidthFloor | undefined>(() => {
    if (!teamKey) return undefined;
    // Each reads the window's tabs itself, so a folded rail follows its cell's tabs.
    const renderRail = (key: string) => <CellRailFace cell={key} />;
    const renderRailName = (key: string) => <CellRailName cell={key} />;
    if (!edge) return { space: (hostWidth) => ({ width: hostWidth }), renderRail, renderRailName };
    return {
      space: (hostWidth) => ({ width: (gridDrawn ? tileGridWidth(teamKey) : null) ?? hostWidth }),
      renderRail,
      renderRailName,
      onArrangement: (drawn, unfold) => publishTileArrangement(teamKey, { drawn, unfold }),
      railSpacer: gridDrawn,
    };
  }, [teamKey, edge, gridDrawn]);
}

export { useTilesFlag };

/** One tile host: it draws the tree of `scope` (a team key draws the team's foreground, today's
 *  every host) and the tile keys act on it. `teamKey` is the same prop by its older name.
 *
 *  - `landmark`: its F6 stop; `"tiles"` also registers the dividers stop after it.
 *  - `role`: `"main"` for the one host a window draws as its main content, else a named region.
 *  - `bodyLayer`: where its bodies draw; by default the main row's dock layer, null for its own.
 *  - `edge`: it draws the window's pins and pinned pane; one host per window does.
 *  - `workspaceLeaves`: the host draws workspace leaves' bodies, and the team view draws none, so
 *    no terminal shows twice; the same switch lets a terminal move into a tile
 *    (`terminal-tile-window.ts`).
 *
 *  The defaults are the one host the terminal section and a satellite mount
 *  (`global-cli.tsx`, `satellite-shell.tsx`). */
export function TileHostMount({
  scope,
  teamKey,
  landmark = "tiles",
  role = "main",
  bodyLayer,
  edge = true,
  workspaceLeaves = HOST_DRAWS_WORKSPACE_LEAVES,
  leading,
  corner,
}: {
  scope?: TileScopeId | null;
  teamKey?: string | null;
  landmark?: LandmarkStop;
  role?: "main" | "region";
  bodyLayer?: HTMLElement | null;
  edge?: boolean;
  workspaceLeaves?: boolean;
  /** Starts the tab row of the tree's top-left tile (`switcherTileOf`): an area's workspace ▾. */
  leading?: ReactNode;
  /** The window's corner (`WindowCorner`) sits over the tree's top-left tile: its first row
   *  starts this far in (a CSS length). */
  corner?: string;
}) {
  const on = useTilesFlag();
  if (!on) return null;
  return (
    <ScopeHost
      scopeId={scope ?? teamKey ?? null}
      landmark={landmark}
      role={role}
      bodyLayer={bodyLayer}
      edge={edge}
      workspaceLeaves={workspaceLeaves}
      leading={leading}
      corner={corner}
    />
  );
}

/** Returns tiled terminals no tile holds to their tray. Its own component, so a session list
 *  change redraws no tile. Main's terminal section mounts it while tiles are on, the host shown
 *  or not (`global-cli.tsx`): a closed satellite's terminals return at once with the section
 *  hidden. The cell tabs it reads are in their store, which needs no host. */
export function TiledTerminalReconcile() {
  useTiledTerminalReconcile();
  return null;
}

/** Closes a workspace tile of `teamKey` its last tab ended in (`useEmptyWorkspaceTileClose`).
 *  Its own component, so the rule redraws no tile. Every window that draws workspace tiles mounts
 *  it while tiles are on: main's terminal section (`global-cli.tsx`) and the satellite shell
 *  (`satellite-shell.tsx`), each closing the tiles the owner map gives it. */
export function WorkspaceTileCloseRule({ teamKey }: { teamKey: string | null }) {
  useEmptyWorkspaceTileClose(teamKey);
  return null;
}

/** The host of one scope. The tree, focus, expand, drags, resizes and the landmark's name are the
 *  scope's; placement, cell tabs, the width floor and the leaves are its team's. */
function ScopeHost({
  scopeId,
  landmark,
  role,
  bodyLayer: ownLayer,
  edge,
  workspaceLeaves,
  leading,
  corner,
}: {
  scopeId: TileScopeId | null;
  landmark: LandmarkStop;
  role: "main" | "region";
  bodyLayer: HTMLElement | null | undefined;
  edge: boolean;
  workspaceLeaves: boolean;
  leading: ReactNode;
  corner: string | undefined;
}) {
  const teamKey = scopeId ? teamOfScope(scopeId) || null : null;
  // Hosting workspace leaves, the host draws a team's whole tree, a preset's included.
  const root = useViewerStore((s) =>
    !scopeId
      ? null
      : isWorkspaceScopeId(scopeId)
        ? selectScopeTileRoot(s, scopeId)
        : workspaceLeaves
          ? selectForegroundTileRoot(s, scopeId)
          : (activeForegroundLayout(s, scopeId)?.root ?? null),
  );
  const { place, orgRoot } = useTilePlace(teamKey);
  const { view: cellTabs, reportBadge } = useCellTabs(teamKey, scopeId);
  // The window's pins mount for the right bar only, and none until the org root is known, so a
  // pinned doc never mounts against an empty root. Under the right slot there is no bar to mount
  // them for.
  const pinKeys = usePinnedEdge((s) => s.pins);
  const rightSlot = useViewerStore(isRightSlot);
  const tileHostRef = useTileHostRef();
  // The owner's reports for the tiles another window's claim waits on.
  useEffect(() => startBodyMovable(), []);
  const pins = useMemo(
    () => (edge && orgRoot && !rightSlot ? new Set(pinKeys) : NO_PINS),
    [edge, orgRoot, pinKeys, rightSlot],
  );
  // The bar's pin, drawn in its place: the docked column, or over the tiles when folded. Only the
  // host with the window's edge draws it.
  const docked = useBarDocked();
  const paneOver = usePinnedEdge((s) => edge && s.folded && s.overlay);
  const paneKey = usePinnedEdge((s) => (edge && (docked || paneOver) ? s.open : null));
  const dockSlot = useRightBarDock((s) => s.slot);
  const paneSlot = edge ? dockSlot : null;
  const dockLayer = useRightBarDock((s) => s.layer);
  const bodyLayer = ownLayer === undefined ? dockLayer : ownLayer;
  // Halved while the renderer is under memory pressure; keep predicates still win.
  const keepAliveCap = useTileKeepAliveCap();
  // Keyboard focus in a tile focuses it; its frames draw the focus edge.
  useEffect(() => (scopeId ? feedTileFocus(scopeId) : undefined), [scopeId]);
  const focused = useTileFocus((s) => (scopeId ? focusOfTeam(s.byTeam, scopeId).focused : null));
  // ⌘R with an app's tile focused reloads it: only in the scope on screen, so a warm hidden
  // team's tiles never take it.
  const ownsKeys = useScopeActive(scopeId);
  const focusedKey = focused && ownsKeys ? tabsOf(cellTabs.cells, focused).active : null;
  useEffect(() => {
    if (!focusedKey || tileKindOf(focusedKey) !== "app") return;
    const onKey = (event: KeyboardEvent) => {
      if (!isReloadChord(event)) return;
      event.preventDefault();
      reloadAppTile(focusedKey);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focusedKey]);
  // The tree's top-left tile carries `leading`; with none, no row has a leading.
  const leadCell = leading ? switcherTileOf(root) : null;
  // The window's corner sits over the same tile.
  const cornerCell = corner ? switcherTileOf(root) : null;
  const tabs = useMemo(
    () => ({
      ...cellTabs,
      focused,
      leadingOf: leadCell ? (cell: string) => (cell === leadCell ? leading : undefined) : undefined,
      cornerCell,
      cornerInset: corner,
    }),
    [cellTabs, focused, leadCell, leading, cornerCell, corner],
  );
  // The tiles are the window's `main` (or a named region) and an F6 stop, inert under an open
  // sheet.
  const landmarkRef = useLandmark(landmark);
  const label = useViewerStore((s) => tilesLandmarkLabel(s, scopeId));
  const [hostEl, setHostEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => (hostEl ? inertUnderSheets(hostEl) : undefined), [hostEl]);
  // The bodies drawn in the main row's layer go inert with the tiles.
  useEffect(() => (bodyLayer ? inertUnderSheets(bodyLayer) : undefined), [bodyLayer]);
  // The bodies are drawn in the layer, outside the tiles' region: F6 still counts them in it.
  useEffect(
    () => (bodyLayer ? registerLandmarkPart(landmark, bodyLayer) : undefined),
    [landmark, bodyLayer],
  );
  // The dividers are the stop after the tiles: F6 lands on the first, and the arrows move it.
  // Another stop's dividers are in its own stop.
  useEffect(() => {
    const host = landmark === "tiles" && hostEl?.querySelector<HTMLElement>("[data-tile-host]");
    return host ? registerLandmark("dividers", host, { only: "[data-tile-divider]" }) : undefined;
  }, [landmark, hostEl]);
  const hostRef = useCallback(
    (el: HTMLDivElement | null) => {
      landmarkRef(el);
      setHostEl(el);
    },
    [landmarkRef],
  );
  const widthFloor = useTeamWidthFloor(teamKey, edge);
  // Every team's workspaces: a body kept past a team switch still reads as its workspace.
  const workspaces = useViewerStore((s) => s.workspaces);
  const leaves = useMemo<Leaves>(
    () => ({
      teamKey,
      workspaceIds: new Set(
        Object.values(workspaces ?? {}).flatMap((list) => list.map((ws) => ws.id)),
      ),
      hosted: workspaceLeaves,
    }),
    [teamKey, workspaces, workspaceLeaves],
  );
  // A drag over one scope's tiles ends when another scope shows.
  useEffect(() => cancelTileDrag, [scopeId]);
  // A divider's release and its double-click's even-out are each one layout step: saved once,
  // recorded once for undo. Its key steps are saved too, with no undo step recorded here.
  const onSizesCommit = useCallback(
    (path: number[], sizes: number[], cause: SizesCommitCause) => {
      const keyed = cause === "key";
      if (scopeId) resizeTileSplit(scopeId, path, sizes, { record: !keyed, keyed });
    },
    [scopeId],
  );
  // An expanded tile fills the area, or spans its row or column; the tiles it hides stay
  // mounted (`TileHost`'s zoom path).
  const view = useTileExpand((s) => (scopeId ? tileViewOf(s.byTeam, scopeId) : null));
  const expandedCell = view?.cell ?? null;
  const zoom = useMemo(
    () => (view && root ? tileViewZoomOf(root, view.cell, view.mode) : null),
    [view, root],
  );
  const expandName =
    scopeId && zoom && expandedCell
      ? tileNameOf(scopeId, tabs.cells.get(expandedCell)?.active ?? expandedCell)
      : null;
  // A cell that left the tree, or no longer has anything to hide that way, ends its expand.
  useEffect(() => {
    if (scopeId && view && root && !zoom) useTileExpand.getState().restore(scopeId);
  }, [scopeId, view, root, zoom]);
  // Minimize is gone: a group the file still holds minimized comes back to its place.
  const closedVersion = useSyncExternalStore(subscribeClosed, closedVersionOf);
  useEffect(() => {
    if (scopeId && root) restoreMinimizedGroups(scopeId);
  }, [scopeId, root, closedVersion]);
  return (
    <>
      {/* Over the content area; only a shown tile-ref body and a rail the host draws take pointer
          input. */}
      <div
        ref={hostRef}
        role={role}
        aria-label={label}
        data-tile-host-mount=""
        onKeyDown={(e) => {
          if (e.key === "Escape" && scopeId && zoom && isExpandEscapeTarget(e.target)) {
            restoreTileView(scopeId);
            if (expandedCell) focusTileCell(scopeId, expandedCell);
          }
        }}
        className={`pointer-events-none absolute inset-x-0 top-0 bottom-0 [&_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none`}
      >
        {/* No chip over the tiles: the group header's box alone shows the state (SV-TW-331).
            The polite region still says what expanded. */}
        <div role="status" aria-live="polite" className="sr-only" data-tile-expand-status="">
          {expandName !== null ? `Expanded ${expandName}` : ""}
        </div>
        <TileDragLayer />
        {/* An agent tile's Stop… asks here: its ⋯ items unmount as the menu closes. */}
        <AgentTileStopHost />
        <HostTiles
          place={place}
          leaves={leaves}
          reportBadge={reportBadge}
          tabs={tabs}
          // No tree until the org root is known, so no body mounts against a missing root.
          node={orgRoot ? root : null}
          zoomPath={zoom?.path ?? null}
          zoomFrom={zoom?.from ?? 0}
          onSizesCommit={onSizesCommit}
          pins={pins}
          keepAliveCap={keepAliveCap}
          paneKey={paneKey}
          paneSlot={paneSlot}
          paneOver={paneOver}
          bodyLayer={bodyLayer}
          widthFloor={widthFloor}
          handleRef={tileHostRef}
        />
      </div>
    </>
  );
}

/** The tile host and what its bodies and tab frames read: the place on screen, the window's
 *  workspace leaves, where an HTML file's badge goes, and the tabs with their actions. Every host
 *  draws its tree through it, with the same bodies, frames, owner gate and window source. */
function HostTiles({
  copy = "tiles",
  place,
  leaves,
  reportBadge,
  tabs,
  ...host
}: {
  copy?: FileCopy;
  place: TilePlace;
  leaves: Leaves;
  reportBadge(key: string, badge: DocBadge | null): void;
  tabs: TileTabsView;
} & Omit<
  TileHostProps,
  | "renderBody"
  | "renderSkeleton"
  | "wrapBody"
  | "cellTabs"
  | "ownerGate"
  | "windowShown"
  | "renderSurface"
>) {
  return (
    <FileCopyContext.Provider value={copy}>
      <PlaceContext.Provider value={place}>
        <LeavesContext.Provider value={leaves}>
          <DocBadgeContext.Provider value={reportBadge}>
            <TileTabsContext.Provider value={tabs}>
              <TileHost
                {...host}
                renderBody={renderBody}
                renderSkeleton={renderSkeleton}
                wrapBody={TabFrame}
                cellTabs={tabs.cells}
                ownerGate={TILE_OWNER_GATE}
                windowShown={WINDOW_SHOWN}
                renderSurface={renderShowingElsewhere}
              />
            </TileTabsContext.Provider>
          </DocBadgeContext.Provider>
        </LeavesContext.Provider>
      </PlaceContext.Provider>
    </FileCopyContext.Provider>
  );
}

/** The place on screen for `teamKey`'s tiles, and its org's root ("" until known). */
function useTilePlace(teamKey: string | null): { place: TilePlace; orgRoot: string } {
  const { orgSlug = null, teamName = null } = teamKey ? parseTeamKey(teamKey) : {};
  const orgRoot = useOrgStore((s) => s.orgs.find((org) => org.slug === orgSlug)?.org_root ?? "");
  const place = useMemo<TilePlace>(
    () => ({ orgRoot, team: orgSlug && teamName ? { org: orgSlug, team: teamName } : null }),
    [orgRoot, orgSlug, teamName],
  );
  return { place, orgRoot };
}

/** The file area holds no workspace leaf: a key there is always a tile ref's body. */
const NO_WORKSPACE_IDS: ReadonlySet<string> = new Set();
const NO_BADGE = () => {};

/**
 * The file area's tile host (`file-area-region.tsx`): one tile, `cell`, whose tabs and their
 * actions are the area's own (`view`), drawn with the same bodies and tab frame as every tile. It
 * belongs to no scope: no tree of a team or workspace holds `cell`, so the tile keys, layout undo
 * and the tile-focus store never see it, and it draws no pins and no width floor. `teamKey` is
 * the team on screen, which a doc body reads as every tile's does. Its bodies draw in
 * `bodyLayer`, the area's own.
 */
export function FileAreaHost({
  cell,
  teamKey,
  view,
  bodyLayer,
}: {
  cell: string;
  teamKey: string | null;
  view: TileTabsView;
  bodyLayer: HTMLElement | null;
}) {
  const node = useMemo<MosaicNode>(() => ({ kind: "leaf", id: cell }), [cell]);
  const keepAliveCap = useTileKeepAliveCap();
  const leaves = useMemo<Leaves>(
    () => ({ teamKey, workspaceIds: NO_WORKSPACE_IDS, hosted: false }),
    [teamKey],
  );
  const { place } = useTilePlace(teamKey);
  useEffect(() => (bodyLayer ? inertUnderSheets(bodyLayer) : undefined), [bodyLayer]);
  return (
    <div
      data-file-area-host=""
      className="pointer-events-none absolute inset-0 [&_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none"
    >
      <HostTiles
        copy="area"
        place={place}
        leaves={leaves}
        reportBadge={NO_BADGE}
        tabs={view}
        node={bodyLayer ? node : null}
        onSizesCommit={NO_SIZES_COMMIT}
        keepAliveCap={keepAliveCap}
        bodyLayer={bodyLayer}
      />
    </div>
  );
}

/** One tile has no divider to release. */
const NO_SIZES_COMMIT = () => {};

/** One `renderBody` for every team and org, so a switch renders no body. */
function renderBody(key: string, context: TileBodyContext) {
  return <LeafBody tileKey={key} context={context} />;
}

function LeafBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const kind = bodyKindOf(tileKey, useContext(LeavesContext));
  if (useNotFound(tileKey)) return <NotFoundBody tileKey={tileKey} />;
  if (!kind) return null;
  return (
    <div data-tile-kind="" className="h-full w-full">
      <kind.Body tileKey={tileKey} context={context} />
    </div>
  );
}
