// SPDX-License-Identifier: MIT
/**
 * A code file's tile: the worktree editor's file pane (`worktree-file-pane.tsx`) as the `file.code`
 * app's body, in the tile's frame. It saves by itself 1 s after the last edit (the same save state
 * in the tab bar as the Markdown editor), saves first on a close, and keeps a file the editor won't
 * open (over the size guard, binary) read-only with its message. An outside write to the file
 * reloads a clean tile in place, flashing the changed lines for 3 s; under unsaved edits it holds
 * autosave and offers the pane's merge. The status line under the body reads from the pane.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useTeamPipelineRepoPath } from "@/shared/hooks/use-team-pipeline-repo-path";
import { useFileRefreshStore, markContentPathChanged } from "@/shared/stores/file-refresh-store";
import { clearOutsideUpdate, noteOwnWrite } from "@/shared/tiling/file-save-state";
import { writeContentFile } from "@/tauri/commands";

import { createAutosave } from "../lib/autosave";
import type { TileDocFile } from "../lib/tile-doc-file";
import { setTileCodeStatus } from "../lib/tile-code-status";
import { setTileFileDirty } from "../lib/tile-dirty-guard";
import { useFileCopy } from "../lib/tile-file-copy";
import { takeReveal, useRevealRequest } from "../lib/tile-file-reveal";
import { registerTileFlush } from "../lib/tile-save-flush";
import { describeFileError, useScopedChangeNonce, type SelectedFile } from "../lib/use-file-editor";
import { useFrameSaveState } from "../lib/use-frame-save-state";
import type { WorktreeEditorBackend } from "../lib/worktree-editor-backend";
import { FLASH_MS } from "./file-tile-footer";
import { FileTilePanels } from "./file-tile-panels";
import type { PaneApi, PaneStatus } from "./worktree-editor/worktree-file-pane";
import { WorktreeFilePane } from "./worktree-editor/worktree-file-pane";

/** The editor's view of a code tile's file: this Mac's disk, written through the content writer
 *  (which keeps the watcher quiet for the save and refreshes what shows the file). No git baseline:
 *  a tile has no change gutter. */
function tileBackend(
  teamContentPath: string,
  failed: { current: string | null },
): WorktreeEditorBackend {
  return {
    location: "local",
    rootPath: teamContentPath,
    listFiles: async () => ({
      paths: [],
      truncated: false,
      includesUntracked: false,
      branch: null,
    }),
    readHead: async () => undefined,
    write: async (path, content, expectedHash) => {
      noteOwnWrite(path);
      try {
        await writeContentFile(path, content, expectedHash);
      } catch (e) {
        failed.current = describeFileError(e);
        throw e;
      }
      failed.current = null;
      noteOwnWrite(path);
      markContentPathChanged("", path);
    },
  };
}

const noop = () => {};

export function CodeTileBody({
  tileKey,
  file,
  visible,
}: {
  tileKey: string;
  file: TileDocFile;
  visible: boolean;
}) {
  return (
    <FileTilePanels tileKey={tileKey} file={file}>
      <CodeTilePane tileKey={tileKey} file={file} visible={visible} />
    </FileTilePanels>
  );
}

function CodeTilePane({
  tileKey,
  file,
  visible,
}: {
  tileKey: string;
  file: TileDocFile;
  visible: boolean;
}) {
  const copy = useFileCopy();
  const path = file.filePath;
  const repoPath = useTeamPipelineRepoPath(null, file.teamKey);
  const refreshKey = useFileRefreshStore((s) => s.contentRefreshKeys[repoPath] ?? 0);
  const changedPaths = useFileRefreshStore((s) => s.lastChangedContextFile[repoPath] ?? null);
  const changedNonce = useScopedChangeNonce(path, refreshKey, changedPaths);

  const failed = useRef<string | null>(null);
  const backend = useMemo(() => tileBackend(file.teamContentPath, failed), [file.teamContentPath]);
  const selected = useMemo<SelectedFile>(() => ({ path, size: null }), [path]);

  const apiRef = useRef<PaneApi | null>(null);
  const registerApi = useCallback((_id: string, api: PaneApi | null) => {
    apiRef.current = api;
  }, []);
  const autosave = useMemo(
    () =>
      createAutosave(async () => {
        const api = apiRef.current;
        if (api?.isDirty()) await api.save();
      }),
    [],
  );
  useEffect(() => () => autosave.cancel(), [autosave]);
  const tile = useMemo(
    () => ({ onEdited: () => autosave.touch(), flashOutsideChangeMs: FLASH_MS }),
    [autosave],
  );

  const [status, setStatus] = useState<PaneStatus | null>(null);
  const onStatus = useCallback((_id: string, next: PaneStatus) => setStatus(next), []);
  const editable = status?.kind === "editable";
  const dirty = !!status?.dirty;

  // An outside change under unsaved edits holds autosave until the person answers the pane's bar.
  const holding = !!status && (status.stale || status.reconciling);
  useEffect(() => {
    autosave.pause(holding);
  }, [autosave, holding]);

  // A close, or anything that asks the tile to save first, saves now and says why it could not.
  useEffect(() => {
    return registerTileFlush(tileKey, copy, async () => {
      autosave.cancel();
      const api = apiRef.current;
      if (!api || !api.isDirty()) return null;
      await api.save();
      if (!api.isDirty()) return null;
      return (
        failed.current ?? "The file changed on disk. Review the changes or keep yours, then close."
      );
    });
  }, [tileKey, copy, autosave]);

  // The tab's dot, the save state in the bar, and the status line.
  useEffect(() => {
    setTileFileDirty(tileKey, dirty, copy);
    return () => setTileFileDirty(tileKey, false, copy);
  }, [tileKey, copy, dirty]);
  useFrameSaveState(path, true, {
    editable,
    readOnly: status?.kind === "placeholder",
    dirty,
    saving: !!status?.saving,
    saveError: status?.saveError ?? null,
  });
  useEffect(() => {
    if (!status || !editable) return setTileCodeStatus(tileKey, copy, null);
    setTileCodeStatus(tileKey, copy, {
      language: status.language,
      cursor: status.cursor,
      indentation: status.indentation,
    });
  }, [tileKey, copy, status, editable]);
  useEffect(() => () => setTileCodeStatus(tileKey, copy, null), [tileKey, copy]);
  // An agent's `tile_open … at` scrolls the editor to its line, once the pane has loaded the file.
  const reveal = useRevealRequest(tileKey);
  useEffect(() => {
    if (!reveal || !status || !apiRef.current) return;
    if ("line" in reveal.target) apiRef.current.revealLine(reveal.target.line);
    takeReveal(tileKey, reveal.id);
  }, [reveal, status, tileKey]);
  // The person's own edit ends the outside change's footer.
  useEffect(() => {
    if (dirty) clearOutsideUpdate(path);
  }, [dirty, path]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-code-tile={tileKey}>
      <WorktreeFilePane
        id={tileKey}
        file={selected}
        active={visible}
        backend={backend}
        changedNonce={changedNonce}
        restore={null}
        onPersistDraft={noop}
        onStatus={onStatus}
        registerApi={registerApi}
        wrapOverride={null}
        hydrated={false}
        tile={tile}
      />
    </div>
  );
}
