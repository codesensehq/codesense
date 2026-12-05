// SPDX-License-Identifier: MIT
/**
 * A file tile's editor, with the tiles flag on: the context editor the viewer uses, keyed by the
 * tile. Its unsaved state marks the tile (`setTileFileDirty`), so the tab shows its dot and every
 * close asks first; the tab's Done asks it to leave as its own Done does; leaving, saved or
 * discarded, turns the tile's edit mode off. Its cursor and scroll are kept per tile.
 */
import { useCallback } from "react";

import { useTeamPipelineRepoPath } from "@/shared/hooks/use-team-pipeline-repo-path";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { fileViewKey } from "@/shared/lib/view-snapshot";

import { setTileFileDirty } from "../lib/tile-dirty-guard";
import { setTileFileEditing, useTileEditDoneAsk } from "../lib/tile-file-edit";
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
  const exitAsk = useTileEditDoneAsk(tileKey, copy);
  const onDirtyChange = useCallback(
    (dirty: boolean) => setTileFileDirty(tileKey, dirty, copy),
    [tileKey, copy],
  );
  const onExit = useCallback(() => {
    setTileFileDirty(tileKey, false, copy);
    setTileFileEditing(tileKey, false, copy);
  }, [tileKey, copy]);
  return (
    <ContextEditorInset
      filePath={filePath}
      scope={null}
      refreshKey={refreshKey}
      changedPaths={changedPaths}
      onExit={onExit}
      onDirtyChange={onDirtyChange}
      viewStateKey={fileViewKey(teamKey, tileKey, copy)}
      exitAsk={exitAsk}
    />
  );
}
