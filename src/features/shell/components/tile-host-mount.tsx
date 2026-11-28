// SPDX-License-Identifier: MIT
/**
 * The one place the tile host mounts in the app. With the tiles flag off it renders nothing and
 * the team view is today's. With it on it lays the host over the content area, on the active
 * team's foreground tree, and fills only tile-ref leaves: a `doc:` leaf is an `HtmlViewer` whose
 * frame loads once. A workspace leaf stays in today's team view, so no terminal gets a second
 * xterm; the host draws nothing over it and takes no pointer input there.
 *
 * Bodies come from the kinds below: the doc body and the content kinds of `tileBodyKinds` (a
 * dashboard, a story page, a diff, Notes, the Inbox). The terminal kind is listed but matches no
 * leaf until workspace leaves move into the host.
 *
 * A doc or story key names no org, so its body resolves against the org that is active when it
 * first mounts and keeps that root: a team or org switch never re-renders or reloads it. While
 * the active team or its org root is unknown the host stays mounted with no tree, so every kept
 * body stays mounted, hidden.
 *
 * Each tile-ref body sits in its tile's tab frame, whose bar shows for one tab or five. The
 * window keeps each cell's tabs (`use-cell-tabs.ts`); until a tab is placed into a cell, each
 * holds one.
 */
import { createContext, memo, useContext, useEffect, useState, type ReactNode } from "react";

import { HtmlViewer } from "@/features/dashboard/components/html-viewer";
import { TileTabFrame, TileTabsContext } from "@/features/viewer/components/tile-tab-frame";
import { join } from "@/shared/lib/path";
import { parseTeamKey } from "@/shared/lib/team-key";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import { activeForegroundLayout, useViewerStore } from "@/shared/stores/viewer-store";
import { TileHost, type TileBodyContext } from "@/shared/tiling/tile-host";

import { tileBodyKinds, type TileBodyKind } from "./tile-body-kinds";
import { useCellTabs } from "./use-cell-tabs";

/** The window's pins. Empty until pins reach the window. */
const PINS: ReadonlySet<string> = new Set();

/** `doc:<team>/<path>`: a file in a team's content. */
const DOC_REF = /^doc:([^/]+)\/(.+)$/;
/** A team slug, as the group store accepts one. */
const TEAM_SEGMENT = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** A doc ref's team and path, or null for a ref the group store would refuse: a bad team, or a
 *  path that is not normalized or holds a local path (`leaf_ref_problem` in `leaf_id.rs`). */
function docRef(key: string): { team: string; path: string } | null {
  const match = DOC_REF.exec(key);
  if (!match) return null;
  const [, team, path] = match;
  if (!TEAM_SEGMENT.test(team)) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\\~:]/.test(path)) return null;
  // A doc ref's path is a logical `/`-delimited content path, never a file-system path.
  // eslint-disable-next-line no-restricted-syntax
  if (path.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  return { team, path };
}

/** The active team's org root, read once by each doc body as it mounts. */
const OrgRootContext = createContext("");

interface BodyKind {
  matches(key: string): boolean;
  Body(props: { tileKey: string; context: TileBodyContext }): ReactNode;
  skeleton: ReactNode;
}

function DocBody({ tileKey, context }: { tileKey: string; context: TileBodyContext }) {
  const orgRoot = useContext(OrgRootContext);
  // The org root this body first mounted under: a later team or org switch changes nothing here.
  const [root] = useState(() => {
    const { team, path } = docRef(tileKey)!;
    const teamRoot = pathToTeamContentDirSync(orgRoot, team);
    return { file: join(teamRoot, path), teamRoot };
  });
  return <DocFrame filePath={root.file} teamContentPath={root.teamRoot} context={context} />;
}

/** The frame's document is set once: `refreshKey` never changes, so nothing here reloads it. */
const DocFrame = memo(function DocFrame({
  filePath,
  teamContentPath,
  context,
}: {
  filePath: string;
  teamContentPath: string;
  context: TileBodyContext;
}) {
  return (
    <HtmlViewer
      filePath={filePath}
      teamContentPath={teamContentPath}
      refreshKey={0}
      visible={context.visible}
      onPageStart={() => context.reportLoading(true)}
      onPageLoad={() => context.reportLoading(false)}
    />
  );
});

/** A content kind's body on the org root it first mounted under, as a doc body keeps its own. */
function onFirstOrgRoot(Body: TileBodyKind["Body"]): BodyKind["Body"] {
  const Pinned = memo(Body);
  return function FirstOrgRootBody({ tileKey, context }) {
    const live = useContext(OrgRootContext);
    const [orgRoot] = useState(live);
    return <Pinned tileKey={tileKey} context={context} orgRoot={orgRoot} />;
  };
}

const KINDS: readonly BodyKind[] = [
  {
    matches: (key) => docRef(key) !== null && /\.html?$/i.test(key),
    Body: DocBody,
    skeleton: <div data-tile-skeleton="doc" className="h-full w-full bg-muted/40" />,
  },
  ...tileBodyKinds.map((kind) => ({ ...kind, Body: onFirstOrgRoot(kind.Body) })),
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

/** A tile-ref body in its tile's tab frame; a workspace leaf, drawn by the team view, has none. */
function TabFrame({ tileKey, children }: { tileKey: string; children: ReactNode }) {
  if (!bodyKindOf(tileKey)) return <>{children}</>;
  return <TileTabFrame tileKey={tileKey}>{children}</TileTabFrame>;
}

/** Whether tiles are on this session; false until the boot value is read. */
function useTilesOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const enabled = await tilesEnabled();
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
  const orgSlug = teamKey ? parseTeamKey(teamKey).orgSlug : null;
  const orgRoot = useOrgStore((s) => s.orgs.find((org) => org.slug === orgSlug)?.org_root ?? "");
  const tabs = useCellTabs();
  return (
    // Over the content area; only a shown tile-ref body takes pointer input.
    <div
      data-tile-host-mount=""
      className="pointer-events-none absolute inset-0 [&_[data-tile-body]:not(:has([data-tile-kind]))]:!pointer-events-none"
    >
      <OrgRootContext.Provider value={orgRoot}>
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
          />
        </TileTabsContext.Provider>
      </OrgRootContext.Provider>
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
