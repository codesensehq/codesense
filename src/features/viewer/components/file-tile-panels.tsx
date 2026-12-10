// SPDX-License-Identifier: MIT
/**
 * A file tile's panels around its body, opened from its tab's ⋯ or by ⌘F: find docked under the
 * tile's bar while the tile isn't editing (the editor has its own find), counting "‹i› of ‹n› in
 * ‹file›" in this body alone; the Metadata band above the body while Metadata is on and the tile
 * isn't editing (raw edit is the one frontmatter writer, as in the viewer); and the "Relate a
 * file…" picker. A click anywhere in the tile outside a frame focuses its panels, which focuses
 * the tile (`tile-focus-feed.ts`), as a click in the viewer focuses its content. The body keeps its place in the tree as a
 * panel opens or closes, so it never remounts. Under the body, a line says when an outside change
 * reloaded the file (`FileTileFooter`). A file tile never holds a read-only layered doc,
 * so the band opens writable. A file app's slots (`file-app.ts`) sit around the body: its bar
 * above, its status line below.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";

import { relateDoc } from "@/features/dashboard/lib/relate-doc";
import { collectRelateCandidates } from "@/features/dashboard/lib/relate-candidates";
import { useTeamPipelineRepoPath } from "@/shared/hooks/use-team-pipeline-repo-path";
import { basename } from "@/shared/lib/path";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useOrgStore } from "@/shared/stores/org-store";
import { listSourceReposForTeam, type SourceRepoOption } from "@/tauri/commands";

import type { TileDocFile } from "../lib/tile-doc-file";
import { useFileCopy } from "../lib/tile-file-copy";
import { useDirtyTileFiles } from "../lib/tile-dirty-guard";
import { useTileFileEditing } from "../lib/tile-file-edit";
import { setTileFilePanel, useTileFilePanel } from "../lib/tile-file-panels";
import { takeReveal, useRevealRequest, type RevealTarget } from "../lib/tile-file-reveal";
import { fileAppOf } from "@/shared/tiling/file-app";
import "./file-app-slots";
import { FileTileFooter } from "./file-tile-footer";
import { FileHistoryDialog } from "./file-history-dialog";
import { FindBar } from "./find-bar";
import { MetadataBand } from "./metadata-band";
import { QuickOpenDialog } from "./quick-open-dialog";
import { useTileDocRelations } from "./use-tile-doc-relations";

interface Props {
  tileKey: string;
  file: TileDocFile;
  children: ReactNode;
}

export function FileTilePanels({ tileKey, file, children }: Props) {
  const metadataOpen = useTileFilePanel(tileKey, "metadata");
  const findOpen = useTileFilePanel(tileKey, "find");
  const historyOpen = useTileFilePanel(tileKey, "history");
  const copy = useFileCopy();
  // A code tile is always its editor: no Rendered side, so find is the editor's own.
  const spec = fileAppOf(file.filePath);
  const editing = useTileFileEditing(tileKey, copy) || spec?.id === "code";
  const AppBar = spec?.appBar;
  const StatusLine = spec?.statusLine;
  const dirty = useDirtyTileFiles(copy).has(tileKey);
  const panelsRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // Edit closes find: the editor has its own, and find's marks never land in it.
  useEffect(() => {
    if (editing) setTileFilePanel(tileKey, "find", false);
  }, [editing, tileKey]);
  const reveal = useRevealRequest(tileKey);
  // A code tile's editor takes its own line, a PDF its page and a sheet its cell; the other types take theirs here.
  useEffect(() => {
    if (!reveal || spec?.id === "code" || spec?.id === "pdf" || spec?.id === "sheet") return;
    let tries = 0;
    const attempt = () => {
      const body = bodyRef.current;
      if (body && revealIn(body, reveal.target, editing)) return takeReveal(tileKey, reveal.id);
      if ((tries += 1) >= REVEAL_TRIES) return takeReveal(tileKey, reveal.id);
      timer = window.setTimeout(attempt, REVEAL_RETRY_MS);
    };
    let timer = window.setTimeout(attempt, 0);
    return () => window.clearTimeout(timer);
  }, [reveal, spec?.id, editing, tileKey]);
  return (
    <div
      ref={panelsRef}
      tabIndex={-1}
      data-file-tile-panels=""
      // The file the tile shows, for the engine's scope check when an agent reads or drives it;
      // what it shows of the file is upstream content, the bars around it the host's own.
      data-cs-file={file.filePath}
      className="flex h-full min-h-0 flex-col outline-none"
    >
      {AppBar && (
        <div data-cs-trusted="" className="contents">
          <AppBar tileKey={tileKey} />
        </div>
      )}
      <FindBar
        visible={findOpen && !editing}
        onClose={() => {
          setTileFilePanel(tileKey, "find", false);
          panelsRef.current?.focus({ preventScroll: true });
        }}
        containerRef={bodyRef}
        containerKey={file.filePath}
        scopeName={basename(file.filePath)}
      />
      {metadataOpen && !editing && <TileMetadataBand tileKey={tileKey} file={file} />}
      <FileTileFooter path={file.filePath} dirty={dirty}>
        <div ref={bodyRef} className="relative h-full min-h-0">
          {children}
        </div>
      </FileTileFooter>
      {StatusLine && <StatusLine tileKey={tileKey} />}
      <TileRelatePicker tileKey={tileKey} file={file} />
      {historyOpen && (
        <FileHistoryDialog
          path={file.filePath}
          onClose={() => setTileFilePanel(tileKey, "history", false)}
        />
      )}
    </div>
  );
}

/** How long a reveal waits for the body to draw the line or heading it names. */
const REVEAL_TRIES = 10;
const REVEAL_RETRY_MS = 100;

/** Scrolls `body` to `target`: a heading in the rendered page, or a line of the Source editor (a
 *  line, or the heading's own line). False while what it names is not drawn yet. */
function revealIn(body: HTMLElement, target: RevealTarget, source: boolean): boolean {
  // A page is a PDF's and a cell a sheet's: their own bodies take them.
  if ("page" in target || "cell" in target) return true;
  let el: Element | undefined;
  if (source) {
    const lines = [...body.querySelectorAll(".cm-line")];
    el =
      "line" in target
        ? lines[target.line - 1]
        : lines.find((l) => (l.textContent ?? "").replace(/^#+\s*/, "").trim() === target.heading);
  } else if ("heading" in target) {
    const want = target.heading.toLowerCase();
    el = [...body.querySelectorAll("h1,h2,h3,h4,h5,h6")].find(
      (h) => (h.textContent ?? "").trim().toLowerCase() === want,
    );
  } else {
    // A rendered page has no lines to land on: the open shows it from the top.
    return true;
  }
  if (!el) return false;
  el.scrollIntoView({ block: "start" });
  return true;
}

function TileMetadataBand({ tileKey, file }: { tileKey: string; file: TileDocFile }) {
  const { orgSlug, teamName } = parseTeamKey(file.teamKey);
  const org = useOrgStore((s) => s.orgs.find((o) => o.slug === orgSlug));
  const orgRoot = org?.org_root ?? "";
  const knownTeams = useMemo(() => (org?.teams ?? []).map((t) => t.name), [org]);
  const repoPath = useTeamPipelineRepoPath(null, file.teamKey);
  const regionId = useId();
  const [sourceRepoOptions, setSourceRepoOptions] = useState<SourceRepoOption[]>([]);
  useEffect(() => {
    if (!orgRoot || !orgSlug || !teamName) return;
    let live = true;
    void listSourceReposForTeam(orgRoot, orgSlug, teamName)
      .then((repos) => live && setSourceRepoOptions(repos))
      .catch(() => live && setSourceRepoOptions([]));
    return () => {
      live = false;
    };
  }, [orgRoot, orgSlug, teamName]);
  return (
    <MetadataBand
      filePath={file.filePath}
      repoPath={repoPath}
      orgRoot={orgRoot || undefined}
      orgSlug={orgSlug || undefined}
      team={teamName || undefined}
      sourceRepoOptions={sourceRepoOptions}
      knownTeams={knownTeams}
      readOnly={false}
      onClose={() => setTileFilePanel(tileKey, "metadata", false)}
      regionId={regionId}
    />
  );
}

function TileRelatePicker({ tileKey, file }: { tileKey: string; file: TileDocFile }) {
  const open = useTileFilePanel(tileKey, "relate");
  if (!open) return null;
  return <OpenRelatePicker tileKey={tileKey} file={file} />;
}

/** The picker's candidates: every file of the team's tree but this one and the ones it relates. */
function OpenRelatePicker({ tileKey, file }: { tileKey: string; file: TileDocFile }) {
  const { tree, relations } = useTileDocRelations(file);
  const items = useMemo(() => {
    const exclude = new Set([file.filePath, ...relations.supportingDocs.map((d) => d.filePath)]);
    return collectRelateCandidates(tree, exclude).map((f) => ({
      id: f.filePath,
      label: f.fileName,
      sublabel: f.filePath,
    }));
  }, [tree, relations.supportingDocs, file.filePath]);
  return (
    <QuickOpenDialog
      open
      onClose={() => setTileFilePanel(tileKey, "relate", false)}
      onSelect={(docPath) => void relateDoc(file.filePath, docPath)}
      placeholder="Relate a file…"
      emptyLabel="No files to relate"
      items={items}
    />
  );
}
