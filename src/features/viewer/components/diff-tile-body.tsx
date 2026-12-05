// SPDX-License-Identifier: MIT
/**
 * A diff as a tile's body: a folder's changes against its base. A header names the folder, its
 * branch and base, and totals the changes; the files grouped by folder sit on the left of the
 * picked file's diff when the tile is wide. Under `NARROW_BELOW_PX` the list fills the tile and a
 * tapped file shows its diff full-width, "‹ Files" back. "Changes | History" switches to the
 * folder's commits. The tab bar holds the rest: the worktree picker, ‹ › and ⋯.
 *
 * It reads only while its tile shows it, and while shown it watches its folder, so a commit or
 * an edit there reads again. It works for any git folder: a story's worktree and any other.
 */
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";
import type { PublishFile } from "@/features/git-sync/lib/types";
import type { DiffNavigator } from "@/shared/components/code-editor/CodeDiffReview";
import { rootWatchKey } from "@/shared/lib/worktree-watch-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { useTileSizeClass } from "@/shared/tiling/use-tile-size-class";
import type { FrameTeam } from "@/tauri/commands";

import { useDiffFolderFacts } from "../lib/use-diff-folder-facts";
import { useDiffTilePrefs } from "../lib/diff-tile-prefs";
import { useRemoteWatchNonce } from "../lib/use-remote-worktree-watch";
import { useRepoWorktreeWatch } from "../lib/use-repo-worktree-watch";
import { useSourceChangeset, useSourceFileRedline } from "../lib/use-source-diff";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import { DiffMissingBody } from "./diff-gone-body";
import { DiffHistoryView } from "./diff-history-view";
import { DiffFileList, groupByFolder } from "./diff-tile-files";
import { SourceDiffPane } from "./source-diff-overlay";
import { diffKeyOfRow, useDiffWorktrees } from "./tile-tab-faces";

/** Each shown diff's change navigator, by tile key, for its bar's ‹ ›. */
const navigators = new Map<string, DiffNavigator>();

/** The change navigator of the diff `tileKey` shows, or null while it shows no file. */
export function diffNavigatorOf(tileKey: string): DiffNavigator | null {
  return navigators.get(tileKey) ?? null;
}

/** Under this width the list and the diff take turns. */
export const NARROW_BELOW_PX = 560;

const STATUS_NOTE = "flex h-full items-center justify-center p-6 text-sm text-muted-foreground";
const ICON_BUTTON =
  "inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40";

/** Whether the element is under `NARROW_BELOW_PX` wide; `forced` makes it so (an XS tile). */
function useNarrow(ref: React.RefObject<HTMLElement | null>, forced: boolean): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const width = el.getBoundingClientRect().width;
      if (width > 0) setNarrow(width < NARROW_BELOW_PX);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return forced || narrow;
}

/** The gist a read error gives: a folder that isn't a repository says so. */
export function isNotRepoError(error: string): boolean {
  return /^open repo:|could not find repository|not a git repo/i.test(error);
}

function ChangesView({
  tileKey,
  repo,
  files,
  narrow,
  list,
  baseRef,
  nonce,
  inline,
  wrap,
}: {
  tileKey: string;
  repo: SourceRepo;
  files: PublishFile[];
  narrow: boolean;
  list: string;
  baseRef: string | undefined;
  nonce: number;
  inline: boolean;
  wrap: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  // Narrow, a file is open only once it is tapped; wide, the first file is open.
  const [opened, setOpened] = useState(false);
  const ordered = groupByFolder(files).flatMap((g) => g.files);
  const file = ordered.find((f) => f.path === picked) ?? ordered[0];
  const at = ordered.indexOf(file);
  const { redline, error: redlineError } = useSourceFileRedline(
    repo,
    file.path,
    file.renamedFrom,
    baseRef,
    nonce,
  );
  const navRef = useCallback(
    (nav: DiffNavigator | null) => {
      if (nav) navigators.set(tileKey, nav);
      else navigators.delete(tileKey);
    },
    [tileKey],
  );
  const step = (by: number) => {
    const next = ordered[at + by];
    if (next) setPicked(next.path);
  };
  const showList = !narrow || !opened;
  const showDiff = !narrow || opened;
  return (
    <div className="flex h-full min-h-0">
      {showList && (
        <DiffFileList
          files={files}
          current={narrow ? null : file.path}
          onPick={(path) => {
            setPicked(path);
            setOpened(true);
          }}
          className={narrow ? "min-w-0 flex-1" : `${list} flex-shrink-0 border-r`}
        />
      )}
      {showDiff && (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex flex-none items-center gap-1 border-b px-1 py-0.5 text-xs">
            {narrow && (
              <button
                type="button"
                className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
                onClick={() => setOpened(false)}
              >
                <ChevronLeft size={14} aria-hidden />
                Files
              </button>
            )}
            <span className="min-w-0 flex-1 truncate px-1" title={file.path}>
              {file.path}
            </span>
            <span className="flex-none tabular-nums text-muted-foreground">
              {at + 1} of {ordered.length}
            </span>
            <button
              type="button"
              aria-label="Previous change"
              className={ICON_BUTTON}
              onClick={() => navigators.get(tileKey)?.prev()}
            >
              <ChevronLeft size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next change"
              className={ICON_BUTTON}
              onClick={() => navigators.get(tileKey)?.next()}
            >
              <ChevronRight size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Previous file"
              className={ICON_BUTTON}
              disabled={at <= 0}
              onClick={() => step(-1)}
            >
              <ChevronUp size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Next file"
              className={ICON_BUTTON}
              disabled={at >= ordered.length - 1}
              onClick={() => step(1)}
            >
              <ChevronDown size={14} aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <SourceDiffPane
              filePath={file.path}
              binary={redline?.binary ?? false}
              status={file.status}
              badges={file.badges}
              before={redline?.before ?? null}
              after={redline?.after ?? null}
              error={redlineError}
              inline={inline}
              wordWrap={wrap}
              expandAll={false}
              navRef={navRef}
            />
          </div>
        </div>
      )}
    </div>
  );
}

type View = "changes" | "history";

export function DiffTileBody({
  tileKey,
  context,
  place,
}: {
  tileKey: string;
  context: TileBodyContext;
  place: { team: FrameTeam | null };
}) {
  const row = useDiffWorktrees().find((r) => diffKeyOfRow(r) === tileKey);
  const repo = row?.repo ?? "";
  // Its own watch key: a worktree's change ticks the nonce, and a tick reads again.
  const watchKey = rootWatchKey(tileKey);
  useRepoWorktreeWatch(watchKey, row?.repo ?? null, context.visible);
  const localNonce = useViewerStore((s) => s.worktreeChangedPath[watchKey]?.nonce ?? 0);
  const remote = row?.repo.kind === "remote" ? row.repo : null;
  const remoteNonce = useRemoteWatchNonce(remote?.machineId ?? null, remote?.handle ?? null);
  const prefs = useDiffTilePrefs(tileKey);
  const nonce = localNonce + remoteNonce + prefs.refresh;
  const { files, loading, error } = useSourceChangeset(repo, row?.baseRef, context.visible, nonce);
  const facts = useDiffFolderFacts(row?.repo ?? null, context.visible && !!row, nonce);
  const rosterPending = useWorktreeRosterStore((s) => s.rows === null && s.error === null);
  const { xs } = useTileSizeClass();
  const rootRef = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(rootRef, xs);
  const [view, setView] = useState<View>("changes");
  const [commit, setCommit] = useState<string | null>(null);

  const { reportLoading } = context;
  useEffect(() => reportLoading(loading), [loading, reportLoading]);

  if (!row)
    return (
      <DiffMissingBody
        tileKey={tileKey}
        place={place}
        fallback={
          <div role="status" className={STATUS_NOTE}>
            {rosterPending
              ? "Loading the changes…"
              : "Can't find this folder. It may have moved or been removed."}
          </div>
        }
      />
    );

  const folder = row.id;
  const branch = row.branch || facts.branch;
  const base = row.baseRef ?? facts.base;
  const added = files?.reduce((sum, f) => sum + (f.added ?? 0), 0) ?? 0;
  const removed = files?.reduce((sum, f) => sum + (f.removed ?? 0), 0) ?? 0;

  let content;
  if (view === "history") {
    content = (
      <div className="flex h-full min-h-0">
        <div className={narrow ? "min-w-0 flex-1" : "w-72 flex-shrink-0 border-r"}>
          <DiffHistoryView repo={row.repo} selected={commit} onSelect={setCommit} narrow={narrow} />
        </div>
        {!narrow && (
          <div className="min-w-0 flex-1">
            {commit === null && files && files.length > 0 ? (
              <ChangesView
                tileKey={tileKey}
                repo={row.repo}
                files={files}
                narrow={false}
                list="w-56"
                baseRef={row.baseRef}
                nonce={nonce}
                inline={prefs.inline}
                wrap={prefs.wrap}
              />
            ) : (
              <div role="status" className={STATUS_NOTE}>
                {commit === null ? "Nothing changed" : "Commit diffs arrive with the history view"}
              </div>
            )}
          </div>
        )}
      </div>
    );
  } else if (error) {
    content = (
      <div role="alert" className={STATUS_NOTE}>
        {isNotRepoError(error) ? "This folder isn't a git repository" : error}
      </div>
    );
  } else if (!files) {
    content = (
      <div role="status" className={STATUS_NOTE}>
        Loading the changes…
      </div>
    );
  } else if (files.length === 0) {
    content = (
      <div role="status" className={`${STATUS_NOTE} flex-col gap-1`}>
        <div className="text-base text-foreground">Nothing changed</div>
        <div>
          {folder}
          {branch ? ` on ${branch}` : ""} matches {base ?? "its base"}
        </div>
      </div>
    );
  } else {
    content = (
      <ChangesView
        tileKey={tileKey}
        repo={row.repo}
        files={files}
        narrow={narrow}
        list="w-64"
        baseRef={row.baseRef}
        nonce={nonce}
        inline={prefs.inline}
        wrap={prefs.wrap}
      />
    );
  }

  const notRepo = !!error && isNotRepoError(error);
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-2 py-1 text-xs">
        <span className="font-semibold" title={row.path}>
          {folder}
        </span>
        {branch && <span className="text-muted-foreground">{branch}</span>}
        {base && !notRepo && <span className="text-muted-foreground">vs {base}</span>}
        {files && files.length > 0 && (
          <span className="tabular-nums text-muted-foreground">
            {files.length} {files.length === 1 ? "file" : "files"}{" "}
            <span className="text-green-500">+{added}</span>{" "}
            <span className="text-red-500">−{removed}</span>
          </span>
        )}
        <div
          role="group"
          aria-label="View"
          className="ml-auto flex overflow-hidden rounded border text-xs"
        >
          {(["changes", "history"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              className={`px-2 py-0.5 ${
                view === v
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-foreground/5"
              }`}
              onClick={() => setView(v)}
            >
              {v === "changes" ? "Changes" : "History"}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1">{content}</div>
    </div>
  );
}
