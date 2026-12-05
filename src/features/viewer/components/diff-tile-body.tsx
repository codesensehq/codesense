// SPDX-License-Identifier: MIT
/**
 * A diff as a tile's body: one worktree of the story against its base, its changed files down
 * the side and the picked one in today's `SourceDiffPane`. The tab bar holds the rest: the
 * worktree picker, ‹ › (through `diffNavigatorOf`) and ⋯.
 *
 * It reads only while its tile shows it, and while shown it watches its worktree, so a commit or
 * an edit there reads again. In an XS tile it shows its file list or its diff, one at a time (a
 * file press shows the diff, "Files" the list), both kept mounted; a short tile keeps both.
 */
import { useCallback, useEffect, useState } from "react";

import type { DiffNavigator } from "@/shared/components/code-editor/CodeDiffReview";
import { rootWatchKey } from "@/shared/lib/worktree-watch-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { useTileSizeClass } from "@/shared/tiling/use-tile-size-class";
import type { FrameTeam } from "@/tauri/commands";

import { useRemoteWatchNonce } from "../lib/use-remote-worktree-watch";
import { useRepoWorktreeWatch } from "../lib/use-repo-worktree-watch";
import { useSourceChangeset, useSourceFileRedline } from "../lib/use-source-diff";
import { DiffMissingBody } from "./diff-gone-body";
import { SourceDiffPane } from "./source-diff-overlay";
import { diffKeyOfRow, useDiffWorktrees } from "./tile-tab-faces";

/** Each shown diff's change navigator, by tile key, for its bar's ‹ ›. */
const navigators = new Map<string, DiffNavigator>();

/** The change navigator of the diff `tileKey` shows, or null while it shows no file. */
export function diffNavigatorOf(tileKey: string): DiffNavigator | null {
  return navigators.get(tileKey) ?? null;
}

const STATUS_NOTE = "flex h-full items-center justify-center p-6 text-sm text-muted-foreground";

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
  const nonce = localNonce + remoteNonce;
  const { files, loading, error } = useSourceChangeset(repo, row?.baseRef, context.visible, nonce);
  const [picked, setPicked] = useState<string | null>(null);
  // Which of the two an XS tile shows; a taller tile shows both.
  const [xsView, setXsView] = useState<"list" | "diff">("list");
  const { xs } = useTileSizeClass();
  const file = files?.find((f) => f.path === picked) ?? files?.[0];
  const { redline, error: redlineError } = useSourceFileRedline(
    repo,
    file?.path ?? null,
    file?.renamedFrom,
    row?.baseRef,
    nonce,
  );

  const { reportLoading } = context;
  useEffect(() => reportLoading(loading), [loading, reportLoading]);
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
            This worktree isn't one of the story's.
          </div>
        }
      />
    );
  if (error)
    return (
      <div role="alert" className={STATUS_NOTE}>
        {error}
      </div>
    );
  if (!files)
    return (
      <div role="status" className={STATUS_NOTE}>
        Loading changes…
      </div>
    );
  if (!file)
    return (
      <div role="status" className={STATUS_NOTE}>
        No changes yet.
      </div>
    );
  return (
    <div className="flex h-full min-h-0">
      <ul
        aria-label="Changed files"
        hidden={xs && xsView === "diff"}
        className={`${xs ? "min-w-0 flex-1" : "w-56 flex-shrink-0 border-r"} overflow-auto py-1`}
      >
        {files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              title={f.path}
              aria-current={f === file ? "true" : undefined}
              onClick={() => {
                setPicked(f.path);
                setXsView("diff");
              }}
              className={`w-full truncate px-2 py-0.5 text-left text-xs ${
                f === file
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-foreground/5"
              }`}
            >
              {f.path}
            </button>
          </li>
        ))}
      </ul>
      <div hidden={xs && xsView === "list"} className="min-w-0 flex-1">
        <div className="flex h-full min-h-0 flex-col">
          {xs && (
            <button
              type="button"
              onClick={() => setXsView("list")}
              className="shrink-0 truncate border-b px-2 py-0.5 text-left text-xs text-muted-foreground hover:bg-foreground/5"
            >
              ‹ Files
            </button>
          )}
          <div className="min-h-0 flex-1">
            <SourceDiffPane
              filePath={file.path}
              binary={redline?.binary ?? false}
              status={file.status}
              badges={file.badges}
              before={redline?.before ?? null}
              after={redline?.after ?? null}
              error={redlineError}
              inline={false}
              wordWrap={false}
              expandAll={false}
              navRef={navRef}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
