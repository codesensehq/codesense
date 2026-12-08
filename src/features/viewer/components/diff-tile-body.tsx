// SPDX-License-Identifier: MIT
/**
 * A diff as a tile's body: a folder's history, the files of the picked row and the picked file's
 * diff. The history's top row is the working changes (the folder's current changes against its
 * base); a commit row shows that commit against its parent. A header names the folder, its
 * branch, what is compared and the totals.
 *
 * By the tile's width: wide (from `WIDE_FROM_PX`) draws history, files and diff in three
 * columns; medium puts the history above the files in one column with the diff beside it; narrow
 * takes one step at a time, history, files, then diff, each with a "‹" back to the one before.
 * It works for any git folder, a story's worktree or not; a folder on a machine has no history
 * yet, so it has the files and the diff.
 *
 * It reads only while its tile shows it, and while shown it watches its folder, so a commit or
 * an edit there reads again.
 */
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import type { DiffNavigator } from "@/shared/components/code-editor/CodeDiffReview";
import { useCopyToClipboard } from "@/shared/hooks/use-copy-to-clipboard";
import { rootWatchKey } from "@/shared/lib/worktree-watch-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { useTileSizeClass } from "@/shared/tiling/use-tile-size-class";
import type { FrameTeam } from "@/tauri/commands";

import { refreshDiffTile, useDiffTilePrefs } from "../lib/diff-tile-prefs";
import { useDiffSelection } from "../lib/use-diff-selection";
import { useDiffFolderFacts } from "../lib/use-diff-folder-facts";
import { useRemoteWatchNonce } from "../lib/use-remote-worktree-watch";
import { useRepoWorktreeWatch } from "../lib/use-repo-worktree-watch";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import { DiffMissingBody } from "./diff-gone-body";
import { DiffHistoryView } from "./diff-history-view";
import { DiffFileColumn, groupByFolder } from "./diff-tile-files";
import { SourceDiffPane } from "./source-diff-overlay";
import { diffKeyOfRow, useDiffWorktrees } from "./tile-tab-faces";

/** Each shown diff's change navigator, by tile key, for its bar's ‹ ›. */
const navigators = new Map<string, DiffNavigator>();

/** The change navigator of the diff `tileKey` shows, or null while it shows no file. */
export function diffNavigatorOf(tileKey: string): DiffNavigator | null {
  return navigators.get(tileKey) ?? null;
}

/** From this width the history, the files and the diff sit in three columns. */
export const WIDE_FROM_PX = 1100;
/** Under this width the history, the files and the diff take turns. */
export const NARROW_BELOW_PX = 560;

type Band = "wide" | "medium" | "narrow";
type Step = "history" | "files" | "diff";

const STATUS_NOTE = "flex h-full items-center justify-center p-6 text-sm text-muted-foreground";
const ICON_BUTTON =
  "inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40";
const TEXT_BUTTON =
  "inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground";

/** The width band of the element; an XS tile is always narrow. */
function useBand(ref: React.RefObject<HTMLElement | null>, xs: boolean): Band {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setWidth(w);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  if (xs || (width > 0 && width < NARROW_BELOW_PX)) return "narrow";
  return width >= WIDE_FROM_PX ? "wide" : "medium";
}

/** Whether a read error says the folder isn't a git repository. */
export function isNotRepoError(error: string): boolean {
  return /^open repo:|could not find repository|not a git repo/i.test(error);
}

const shortSha = (sha: string) => sha.slice(0, 7);

function Toolbar({
  tileKey,
  path,
  at,
  count,
  back,
  onBack,
  onStep,
}: {
  tileKey: string;
  path: string;
  at: number;
  count: number;
  back: string | null;
  onBack: () => void;
  onStep: (by: number) => void;
}) {
  return (
    <div className="flex flex-none items-center gap-1 border-b px-1 py-0.5 text-xs">
      {back && (
        <button type="button" className={TEXT_BUTTON} onClick={onBack}>
          <ChevronLeft size={14} aria-hidden />
          {back}
        </button>
      )}
      <span className="min-w-0 flex-1 truncate px-1" title={path}>
        {path}
      </span>
      <span className="flex-none tabular-nums text-muted-foreground">
        {at + 1} of {count}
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
        onClick={() => onStep(-1)}
      >
        <ChevronUp size={14} aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Next file"
        className={ICON_BUTTON}
        disabled={at >= count - 1}
        onClick={() => onStep(1)}
      >
        <ChevronDown size={14} aria-hidden />
      </button>
    </div>
  );
}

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
  const repo = row?.repo ?? { kind: "local" as const, cwd: "" };
  // Its own watch key: a worktree's change ticks the nonce, and a tick reads again.
  const watchKey = rootWatchKey(tileKey);
  useRepoWorktreeWatch(watchKey, row?.repo ?? null, context.visible);
  const localNonce = useViewerStore((s) => s.worktreeChangedPath[watchKey]?.nonce ?? 0);
  const remote = row?.repo.kind === "remote" ? row.repo : null;
  const remoteNonce = useRemoteWatchNonce(remote?.machineId ?? null, remote?.handle ?? null);
  const prefs = useDiffTilePrefs(tileKey);
  const nonce = localNonce + remoteNonce + prefs.refresh;

  const [selected, setSelected] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("history");
  const sel = useDiffSelection(repo, selected, row?.baseRef, nonce);
  const facts = useDiffFolderFacts(row?.repo ?? null, context.visible && !!row, nonce);
  const rosterPending = useWorktreeRosterStore((s) => s.rows === null && s.error === null);
  const { xs } = useTileSizeClass();
  const rootRef = useRef<HTMLDivElement>(null);
  const band = useBand(rootRef, xs);
  const { handleCopy } = useCopyToClipboard();

  const { reportLoading } = context;
  useEffect(() => reportLoading(sel.loading), [sel.loading, reportLoading]);
  const navRef = useCallback(
    (nav: DiffNavigator | null) => {
      if (nav) navigators.set(tileKey, nav);
      else navigators.delete(tileKey);
    },
    [tileKey],
  );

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
  const hasHistory = row.repo.kind === "local";
  const narrow = band === "narrow";
  const branchName = row.branch || facts.branch;
  const branch = branchName === "detached" ? "HEAD (detached)" : branchName;
  const base = row.baseRef ?? facts.base;
  const files = sel.files;
  const added = files?.reduce((sum, f) => sum + (f.added ?? 0), 0) ?? 0;
  const removed = files?.reduce((sum, f) => sum + (f.removed ?? 0), 0) ?? 0;
  const against = selected === null ? `vs ${base ?? "its base"}` : "vs its parent";
  const compared =
    selected === null ? `working changes ${against}` : `${shortSha(selected)} ${against}`;
  const ordered = files ? groupByFolder(files).flatMap((g) => g.files) : [];
  const file = ordered.find((f) => f.path === sel.file) ?? ordered[0];
  const at = file ? ordered.indexOf(file) : 0;
  const notRepo = !!sel.error && isNotRepoError(sel.error);

  // A tile with no history starts at its files.
  const shownStep: Step = hasHistory || step !== "history" ? step : "files";
  const pickRow = (sha: string | null) => {
    setSelected(sha);
    setStep("files");
  };
  const pickFile = (path: string) => {
    sel.selectFile(path);
    setStep("diff");
  };
  const stepFile = (by: number) => {
    const next = ordered[at + by];
    if (next) sel.selectFile(next.path);
  };

  const history = hasHistory ? (
    <DiffHistoryView
      repo={row.repo}
      selected={selected}
      onSelect={pickRow}
      narrow={narrow}
      baseRef={row.baseRef}
      worktreeNonce={nonce}
    />
  ) : null;

  const empty = (
    <div role="status" className={`${STATUS_NOTE} flex-col gap-1 text-center`}>
      <div className="text-base text-foreground">Nothing changed</div>
      {selected === null && (
        <div>
          {folder}
          {branch ? ` on ${branch}` : ""} matches {base ?? "its base"}
        </div>
      )}
    </div>
  );
  const title = selected === null ? "Working changes" : `Files in ${shortSha(selected)}`;
  const note = selected === null ? against : "vs its parent";
  const filesColumn = (
    <DiffFileColumn
      title={title}
      note={note}
      files={ordered}
      current={narrow ? null : (file?.path ?? null)}
      onPick={pickFile}
      empty={
        files === null ? (
          <div role="status" className={STATUS_NOTE}>
            Loading the changes…
          </div>
        ) : (
          empty
        )
      }
      className={
        narrow ? "h-full" : band === "wide" ? "w-80 flex-shrink-0 border-r" : "min-h-0 flex-1"
      }
    />
  );
  const diff = file ? (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <Toolbar
        tileKey={tileKey}
        path={file.path}
        at={at}
        count={ordered.length}
        back={narrow ? "Files" : null}
        onBack={() => setStep("files")}
        onStep={stepFile}
      />
      <div className="min-h-0 flex-1">
        <SourceDiffPane
          filePath={file.path}
          binary={sel.redline?.binary ?? false}
          status={file.status}
          badges={file.badges}
          before={sel.redline?.before ?? null}
          after={sel.redline?.after ?? null}
          error={sel.redlineError}
          inline={prefs.inline}
          wordWrap={prefs.wrap || band !== "wide"}
          expandAll={false}
          navRef={navRef}
        />
      </div>
    </div>
  ) : (
    <div className="min-w-0 flex-1" />
  );

  let content;
  if (notRepo) {
    content = (
      <div role="alert" className={`${STATUS_NOTE} flex-col gap-1`}>
        This folder isn't a git repository
      </div>
    );
  } else if (sel.error) {
    content = (
      <div role="alert" className={`${STATUS_NOTE} flex-col gap-2`}>
        <div>{sel.error}</div>
        <div className="flex gap-2">
          <button type="button" className={TEXT_BUTTON} onClick={() => refreshDiffTile(tileKey)}>
            Try again
          </button>
          <button type="button" className={TEXT_BUTTON} onClick={() => handleCopy(sel.error ?? "")}>
            Copy details
          </button>
        </div>
      </div>
    );
  } else if (narrow) {
    content =
      shownStep === "history" ? (
        history
      ) : shownStep === "files" ? (
        <div className="flex h-full flex-col">
          {hasHistory && (
            <div className="flex-none border-b px-1 py-0.5">
              <button type="button" className={TEXT_BUTTON} onClick={() => setStep("history")}>
                <ChevronLeft size={14} aria-hidden />
                History
              </button>
            </div>
          )}
          <div className="min-h-0 flex-1">{filesColumn}</div>
        </div>
      ) : (
        diff
      );
  } else if (band === "wide") {
    content = (
      <div className="flex h-full min-h-0">
        {history && <div className="w-80 flex-shrink-0 border-r">{history}</div>}
        {filesColumn}
        {diff}
      </div>
    );
  } else {
    content = (
      <div className="flex h-full min-h-0">
        <div className="flex w-72 flex-shrink-0 flex-col border-r">
          {history && <div className="h-2/5 min-h-0 border-b">{history}</div>}
          {filesColumn}
        </div>
        {diff}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-2 py-1 text-xs">
        <span className="font-semibold" title={row.path}>
          {folder}
        </span>
        {branch && <span className="text-muted-foreground">{branch}</span>}
        {!notRepo && <span className="text-muted-foreground">{compared}</span>}
        {files && files.length > 0 && (
          <span className="tabular-nums text-muted-foreground">
            {files.length} {files.length === 1 ? "file" : "files"}{" "}
            <span className="text-[color:var(--cs-status-added)]">+{added}</span>{" "}
            <span className="text-[color:var(--cs-status-deleted)]">−{removed}</span>
          </span>
        )}
        <button
          type="button"
          aria-label="Refresh"
          title="Refresh"
          className={`${ICON_BUTTON} ml-auto`}
          onClick={() => refreshDiffTile(tileKey)}
        >
          <RefreshCw size={13} aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1">{content}</div>
    </div>
  );
}
