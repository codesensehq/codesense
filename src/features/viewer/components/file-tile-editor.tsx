// SPDX-License-Identifier: MIT
/**
 * A file tile's editor, with the tiles flag on: the context editor the viewer uses, in the tile's
 * frame, keyed by the tile. It saves by itself 1 s after the last edit. Its unsaved state marks the
 * tile (`setTileFileDirty`), so the tab shows its dot; every close, and leaving Source, saves
 * first through the flush it registers, and asks nothing. Its cursor and scroll are kept per tile.
 */
import { useCallback, useRef } from "react";

import type { CodeEditorHandle } from "@/shared/components/code-editor";
import { useTeamPipelineRepoPath } from "@/shared/hooks/use-team-pipeline-repo-path";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { fileViewKey } from "@/shared/lib/view-snapshot";

import { setTileFileDirty } from "../lib/tile-dirty-guard";
import { setTileEditorHandle } from "../lib/tile-editor-handle";
import { setTileFileEditing } from "../lib/tile-file-edit";
import { registerTileFlush, type TileFlush } from "../lib/tile-save-flush";
import { useFileCopy } from "../lib/tile-file-copy";
import { ContextEditorInset } from "./context-editor-inset";

export function FileTileEditor({
  tileKey,
  teamKey,
  filePath,
}: {
  tileKey: string;
  teamKey: string;
  filePath: string;
}) {
  const repoPath = useTeamPipelineRepoPath(null, teamKey);
  const refreshKey = useFileRefreshStore((s) => s.contentRefreshKeys[repoPath] ?? 0);
  const changedPaths = useFileRefreshStore((s) => s.lastChangedContextFile[repoPath] ?? null);
  const copy = useFileCopy();
  const flushOff = useRef<(() => void) | null>(null);
  const onDirtyChange = useCallback(
    (dirty: boolean) => setTileFileDirty(tileKey, dirty, copy),
    [tileKey, copy],
  );
  const onExit = useCallback(() => {
    setTileFileDirty(tileKey, false, copy);
    setTileFileEditing(tileKey, false, copy);
  }, [tileKey, copy]);
  const registerFlush = useCallback(
    (flush: TileFlush | null) => {
      if (flush) flushOff.current = registerTileFlush(tileKey, copy, flush);
      else flushOff.current?.();
    },
    [tileKey, copy],
  );
  const onEditorHandle = useCallback(
    (handle: CodeEditorHandle | null) => setTileEditorHandle(tileKey, copy, handle),
    [tileKey, copy],
  );
  return (
    <ContextEditorInset
      filePath={filePath}
      scope={null}
      refreshKey={refreshKey}
      changedPaths={changedPaths}
      onExit={onExit}
      onDirtyChange={onDirtyChange}
      viewStateKey={fileViewKey(teamKey, tileKey, copy)}
      frame
      registerFlush={registerFlush}
      onEditorHandle={onEditorHandle}
    />
  );
}
