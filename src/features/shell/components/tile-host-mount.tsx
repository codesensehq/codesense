// SPDX-License-Identifier: MIT
/**
 * The one place the tile host mounts in the app. With the tiles flag off it renders nothing and
 * the team view is today's. With it on it lays the host over the content area, on the active
 * team's foreground tree, and fills only tile-ref leaves: a `doc:` leaf is an `HtmlViewer` whose
 * frame loads once. A workspace leaf stays in today's team view, so no terminal gets a second
 * xterm; the host draws nothing over it and takes no pointer input there.
 *
 * Bodies come from the kinds below: the doc bodies (an HTML file's frame, a markdown file's
 * viewer) and the content kinds of `tileBodyKinds` (a dashboard, a story page, a diff, Notes, the
 * Inbox). The terminal kind is listed but matches no leaf until workspace leaves move into the
 * host.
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
 * from the host's rect. The host draws the 250 px floor: the smallest tile folds to a rail. With
 * no team grid drawn the nav collapses first, drawn only (`nav-solver-fold.ts`: widening or the
 * person's own toggle ends it), and the host draws the rails; while the grid is drawn the floor
 * solves over its width and the grid draws the rails under its own dividers.
 */
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { HtmlViewer, type DocBadge } from "@/features/dashboard/components/html-viewer";
import { StoryAwareMarkdown } from "@/features/dashboard/components/story-aware-markdown";
import { DiffWorktreesProvider } from "@/features/viewer/components/diff-worktrees";
import { TileRailFace } from "@/features/viewer/components/tile-tab-bar";
import { TileTabFrame, TileTabsContext } from "@/features/viewer/components/tile-tab-frame";
import {
  publishTileArrangement,
  tileGridWidth,
  useTileGridDrawn,
} from "@/features/viewer/lib/tile-arrangement";
import { join } from "@/shared/lib/path";
import { buildTeamKey, parseTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { setNavSolverFold } from "@/shared/stores/nav-solver-fold";
import { useOrgStore } from "@/shared/stores/org-store";
import { activeForegroundLayout, useViewerStore } from "@/shared/stores/viewer-store";
import { readTileFlag } from "@/shared/tiling/hosted-frame";
import { TileHost, type TileBodyContext, type TileWidthFloor } from "@/shared/tiling/tile-host";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { TileSizeProvider } from "@/shared/tiling/use-tile-size-class";

import { tileBodyKinds, type TileBodyKind, type TilePlace } from "./tile-body-kinds";
import { DocBadgeContext, useCellTabs } from "./use-cell-tabs";

/** The window's pins. Empty until pins reach the window. */
const PINS: ReadonlySet<string> = new Set();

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
const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

/** A doc's file and its team's content folder, on its own org's root, which no team or org
 *  switch changes; null until that root is known. */
function useDocFile(tileKey: string) {
  const { org, team, path } = docRef(tileKey)!;
  const orgRoot = useOrgStore((s) => s.orgs.find((o) => o.slug === org)?.org_root ?? "");
  if (!orgRoot) return null;
  const teamRoot = pathToTeamContentDirSync(orgRoot, team);
  return {
    filePath: join(teamRoot, path),
    teamContentPath: teamRoot,
    teamKey: buildTeamKey(org, team),
  };
}

function DocBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const file = useDocFile(tileKey);
  const report = useContext(DocBadgeContext);
  const onBadge = useCallback(
    (badge: DocBadge | null) => report(tileKey, badge),
    [report, tileKey],
  );
  if (!file) return null;
  return (
    <DocFrame
      filePath={file.filePath}
      teamContentPath={file.teamContentPath}
      context={context}
      onBadge={onBadge}
    />
  );
}

/** The frame's document is set once: `refreshKey` never changes, so nothing here reloads it. */
const DocFrame = memo(function DocFrame({
  filePath,
  teamContentPath,
  context,
  onBadge,
}: {
  filePath: string;
  teamContentPath: string;
  context: TileBodyContext;
  onBadge(badge: DocBadge | null): void;
}) {
  return (
    <HtmlViewer
      filePath={filePath}
      teamContentPath={teamContentPath}
      refreshKey={0}
      visible={context.visible}
      onPageStart={() => context.reportLoading(true)}
      onPageLoad={() => context.reportLoading(false)}
      onBadge={onBadge}
    />
  );
});

/** A markdown file in its team's content, in the viewer an `.md` tab opens. */
function MarkdownDocBody({ tileKey }: { tileKey: string }) {
  const file = useDocFile(tileKey);
  if (!file) return null;
  return (
    <StoryAwareMarkdown
      hostTeamKey={file.teamKey}
      filePath={file.filePath}
      teamContentPath={file.teamContentPath}
    />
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

const KINDS: readonly BodyKind[] = [
  { matches: (key) => isHtml(docRef(key)?.path ?? ""), Body: DocBody, skeleton: docSkeleton },
  {
    matches: (key) => isMarkdown(docRef(key)?.path ?? ""),
    Body: MarkdownDocBody,
    skeleton: docSkeleton,
  },
  ...tileBodyKinds.map((kind) => ({ ...kind, Body: onFirstPlace(kind.Body) })),
  {
    // Workspace leaves render in the team view for now.
    matches: () => false,
    Body: () => null,
    skeleton: <div data-tile-skeleton="terminal" className="h-full w-full bg-muted/40" />,
  },
];
const bodyKindOf = (key: string) => KINDS.find((kind) => kind.matches(key));
const renderSkeleton = (key: string) => bodyKindOf(key)?.skeleton ?? null;
/** The overlay's dividers take no input: the team view commits sizes. */
const ignoreSizes = () => {};

/** A tile-ref body in its tile's size provider and tab frame; a workspace leaf, drawn by the
 *  team view, has none. A diff's frame holds its story's worktrees, for its body and its bar's
 *  picker. */
function TabFrame({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  if (!bodyKindOf(tileKey)) return <>{children}</>;
  return (
    <TileSizeProvider tileKey={tileKey}>
      <DiffWorktreesProvider tileKey={tileKey}>
        <TileTabFrame tileKey={tileKey}>{children}</TileTabFrame>
      </DiffWorktreesProvider>
    </TileSizeProvider>
  );
}

/** The host's width floor for the team on screen. While the team grid is drawn it solves over
 *  the grid's width, which no nav shares (the grid sits in the terminal section, below the nav),
 *  and leaves the rails to the grid. With no grid drawn it solves over the host's width as if the
 *  nav were open, the nav folding first, and draws its own rails; a nav the person collapsed
 *  gives nothing back. The floor's own fold is drawn only (`nav-solver-fold`): it never writes
 *  the stored nav state. */
function useTeamWidthFloor(
  teamKey: string | null,
  describe: (key: string) => Parameters<typeof TileRailFace>[0]["tab"],
): TileWidthFloor | undefined {
  const navOpenPx = useViewerStore((s) => s.settings?.sidebarWidth) ?? 240;
  const personCollapsed = useViewerStore(
    (s) => (teamKey ? s.navCollapsed[teamKey] : false) ?? false,
  );
  const gridDrawn = useTileGridDrawn(teamKey);
  const navGives = personCollapsed ? 0 : navOpenPx;
  const describeRef = useRef(describe);
  useEffect(() => {
    describeRef.current = describe;
  }, [describe]);
  useEffect(() => {
    if (!teamKey) return;
    return () => {
      publishTileArrangement(teamKey, null);
      setNavSolverFold(teamKey, false);
    };
  }, [teamKey]);
  // One per team, so a resize or the fold itself never tells the floor's need again.
  const onNavFold = useCallback(
    (collapse: boolean) => {
      if (teamKey) setNavSolverFold(teamKey, collapse);
    },
    [teamKey],
  );
  return useMemo<TileWidthFloor | undefined>(
    () =>
      teamKey
        ? {
            space: (hostWidth) => {
              const grid = gridDrawn ? tileGridWidth(teamKey) : null;
              return grid === null
                ? { width: hostWidth - navGives, navWidth: navGives }
                : { width: grid, navWidth: 0 };
            },
            onNavFold,
            renderRail: (key) => <TileRailFace tab={describeRef.current(key)} />,
            onArrangement: (drawn, unfold) => publishTileArrangement(teamKey, { drawn, unfold }),
            railSpacer: gridDrawn,
          }
        : undefined,
    [teamKey, onNavFold, navGives, gridDrawn],
  );
}

/** Whether tiles are on this session; false until the boot value is read. */
function useTilesOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const enabled = await tilesEnabled();
      // The frame checks read the same flag; they have it before any tile frame exists.
      if (enabled) await readTileFlag();
      if (live) setOn(enabled);
    })();
    return () => {
      live = false;
    };
  }, []);
  return on;
}

export function TileHostMount({ teamKey }: { teamKey: string | null }) {
  const on = useTilesOn();
  if (!on) return null;
  return <ActiveTeamHost teamKey={teamKey} />;
}

function ActiveTeamHost({ teamKey }: { teamKey: string | null }) {
  const root = useViewerStore((s) =>
    teamKey ? (activeForegroundLayout(s, teamKey)?.root ?? null) : null,
  );
  const { orgSlug = null, teamName = null } = teamKey ? parseTeamKey(teamKey) : {};
  const orgRoot = useOrgStore((s) => s.orgs.find((org) => org.slug === orgSlug)?.org_root ?? "");
  const { view: tabs, reportBadge } = useCellTabs(teamKey);
  const widthFloor = useTeamWidthFloor(teamKey, tabs.describe);
  const place = useMemo<TilePlace>(
    () => ({ orgRoot, team: orgSlug && teamName ? { org: orgSlug, team: teamName } : null }),
    [orgRoot, orgSlug, teamName],
  );
  return (
    // Over the content area; only a shown tile-ref body and a rail the host draws take pointer
    // input.
    <div
      data-tile-host-mount=""
      className="pointer-events-none absolute inset-0 [&_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none"
    >
      <PlaceContext.Provider value={place}>
        <DocBadgeContext.Provider value={reportBadge}>
          <TileTabsContext.Provider value={tabs}>
            <TileHost
              // No tree until the org root is known, so no body mounts against a missing root.
              node={orgRoot ? root : null}
              renderBody={renderBody}
              renderSkeleton={renderSkeleton}
              wrapBody={TabFrame}
              cellTabs={tabs.cells}
              onSizesCommit={ignoreSizes}
              pins={PINS}
              widthFloor={widthFloor}
            />
          </TileTabsContext.Provider>
        </DocBadgeContext.Provider>
      </PlaceContext.Provider>
    </div>
  );
}

/** One `renderBody` for every team and org, so a switch renders no body. */
function renderBody(key: string, context: TileBodyContext) {
  const kind = bodyKindOf(key);
  if (!kind) return null;
  return (
    <div data-tile-kind="" className="h-full w-full">
      <kind.Body tileKey={key} context={context} />
    </div>
  );
}
