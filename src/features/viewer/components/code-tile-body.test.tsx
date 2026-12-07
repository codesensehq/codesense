// SPDX-License-Identifier: MIT
import { act, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fileSaveStateOf, resetFileSaveStateForTests } from "@/shared/tiling/file-save-state";

import { isTileFileDirty } from "../lib/tile-dirty-guard";
import { flushTileFile, resetTileFlushesForTests } from "../lib/tile-save-flush";
import { resetTileCodeStatusForTests, useTileCodeStatus } from "../lib/tile-code-status";
import type { PaneApi, PaneStatus } from "./worktree-editor/worktree-file-pane";

// The pane is stubbed: it reports a status and hands over an api, and the tile body's job (autosave
// from an edit, save-first on a close, the save state, the status line, the read-only guard) is
// driven through them.
const pane = vi.hoisted(() => ({
  props: null as null | Record<string, any>,
  save: vi.fn(),
  dirty: false,
}));
vi.mock("./worktree-editor/worktree-file-pane", () => ({
  WorktreeFilePane: (props: Record<string, any>) => {
    pane.props = props;
    return null;
  },
}));
vi.mock("./file-tile-panels", () => ({
  FileTilePanels: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/shared/hooks/use-team-pipeline-repo-path", () => ({
  useTeamPipelineRepoPath: () => "/repo",
}));
vi.mock("@/tauri/commands", () => ({ writeContentFile: vi.fn() }));

import { CodeTileBody } from "./code-tile-body";

const FILE = {
  filePath: "src/app.ts",
  teamContentPath: "/content",
  teamKey: "org/team",
  private: false,
};
const KEY = "file:org/team/src/app.ts";

const status = (over: Partial<PaneStatus> = {}): PaneStatus => ({
  kind: "editable",
  dirty: false,
  saving: false,
  saveError: null,
  stale: false,
  reconciling: false,
  language: "typescript",
  lineEnding: "\n",
  indentation: { useTabs: false, size: 2 },
  cursor: { line: 3, column: 5, selectedChars: 0, selections: 1 } as PaneStatus["cursor"],
  changes: null,
  baselineKnown: false,
  lineWrap: false,
  ...over,
});

function report(over: Partial<PaneStatus>) {
  act(() => pane.props!.onStatus(KEY, status(over)));
}

let probe: ReturnType<typeof renderHook<ReturnType<typeof useTileCodeStatus>, unknown>>;

beforeEach(() => {
  vi.useFakeTimers();
  pane.dirty = false;
  pane.save.mockReset().mockImplementation(async () => {
    pane.dirty = false;
  });
  probe = renderHook(() => useTileCodeStatus(KEY, "tiles"));
  render(<CodeTileBody tileKey={KEY} file={FILE} visible />);
  const api = { save: pane.save, isDirty: () => pane.dirty } as unknown as PaneApi;
  act(() => pane.props!.registerApi(KEY, api));
});
afterEach(() => {
  vi.useRealTimers();
  resetFileSaveStateForTests();
  resetTileFlushesForTests();
  resetTileCodeStatusForTests();
});

describe("a code tile", () => {
  it("autosaves 1 s after the last edit, and the tab shows Edited, Saving…, then Saved", async () => {
    report({});
    pane.dirty = true;
    report({ dirty: true });
    act(() => pane.props!.tile.onEdited());
    expect(fileSaveStateOf("src/app.ts").kind).toBe("edited");
    expect(isTileFileDirty(KEY, "tiles")).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(pane.save).not.toHaveBeenCalled();
    act(() => pane.props!.tile.onEdited());
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(pane.save).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(pane.save).toHaveBeenCalledTimes(1);

    report({ dirty: true, saving: true });
    expect(fileSaveStateOf("src/app.ts").kind).toBe("saving");
    report({});
    expect(fileSaveStateOf("src/app.ts").kind).toBe("saved");
  });

  it("holds autosave while the file changed under unsaved edits", async () => {
    pane.dirty = true;
    report({ dirty: true, stale: true });
    act(() => pane.props!.tile.onEdited());
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(pane.save).not.toHaveBeenCalled();
  });

  it("saves first on a close, and says why when it could not", async () => {
    report({ dirty: true });
    pane.dirty = true;
    expect(await flushTileFile(KEY, "tiles")).toBeNull();
    expect(pane.save).toHaveBeenCalledTimes(1);

    pane.dirty = true;
    pane.save.mockImplementation(async () => {});
    expect(await flushTileFile(KEY, "tiles")).toMatch(/changed on disk/);
  });

  it("feeds the status line: language, cursor, indentation", () => {
    report({});
    expect(probe.result.current).toEqual({
      language: "typescript",
      cursor: { line: 3, column: 5, selectedChars: 0, selections: 1 },
      indentation: { useTabs: false, size: 2 },
    });
  });

  it("stays read-only, with no status line, for a file the editor will not open", () => {
    report({ kind: "placeholder" });
    expect(fileSaveStateOf("src/app.ts").kind).toBe("readonly");
    expect(probe.result.current).toBeNull();
  });
});
