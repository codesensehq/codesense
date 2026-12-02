// SPDX-License-Identifier: MIT
/**
 * A file tile's editor: the context editor, keyed by its tile. Its unsaved state feeds the tile
 * dirty guard, its tab's Done asks it to leave, and leaving turns the tile's edit mode off.
 */
import { act, render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";

import { isTileFileDirty, resetTileDirtyForTests, setTileFileDirty } from "../lib/tile-dirty-guard";
import {
  askTileEditDone,
  isTileFileEditing,
  resetTileFileEditForTests,
  setTileFileEditing,
} from "../lib/tile-file-edit";
import { FileTileEditor } from "./file-tile-editor";

interface InsetProps {
  filePath: string;
  scope: unknown;
  refreshKey: number;
  changedPaths: Set<string> | null;
  onExit(): void;
  onDirtyChange?(dirty: boolean): void;
  viewStateKey?: string;
  exitAsk?: number;
}
const inset = vi.hoisted(() => ({ props: null as InsetProps | null }));
vi.mock("./context-editor-inset", () => ({
  ContextEditorInset: (p: InsetProps) => {
    inset.props = p;
    return <div data-inset-of={p.filePath} />;
  },
}));
vi.mock("@/shared/hooks/use-team-pipeline-repo-path", () => ({
  useTeamPipelineRepoPath: (_ws: unknown, teamKey: string) =>
    teamKey === "acme:core" ? "/orgs/acme" : "",
}));

const KEY = "doc:acme:core/notes.md";
const FILE = "/orgs/acme/core/content/notes.md";
const props = () => inset.props!;

const renderEditor = () =>
  render(<FileTileEditor tileKey={KEY} teamKey="acme:core" filePath={FILE} />);

beforeEach(() => {
  inset.props = null;
  resetTileDirtyForTests();
  resetTileFileEditForTests();
  useFileRefreshStore.setState({ contentRefreshKeys: {}, lastChangedContextFile: {} });
});

describe("a file tile's editor", () => {
  it("edits the tile's file, with no scope chip, and its view state kept per tile", () => {
    renderEditor();
    expect(props().filePath).toBe(FILE);
    expect(props().scope).toBeNull();
    expect(props().viewStateKey).toContain(KEY);
  });

  it("marks the tile unsaved while its text differs from the file", () => {
    renderEditor();
    act(() => props().onDirtyChange?.(true));
    expect(isTileFileDirty(KEY)).toBe(true);
    act(() => props().onDirtyChange?.(false));
    expect(isTileFileDirty(KEY)).toBe(false);
  });

  it("asks the editor to leave on each Done from the tab", () => {
    renderEditor();
    expect(props().exitAsk).toBe(0);
    act(() => askTileEditDone(KEY));
    expect(props().exitAsk).toBe(1);
  });

  it("leaving turns the tile's edit mode off and drops its unsaved mark", () => {
    setTileFileEditing(KEY, true);
    setTileFileDirty(KEY, true);
    renderEditor();
    act(() => props().onExit());
    expect(isTileFileEditing(KEY)).toBe(false);
    expect(isTileFileDirty(KEY)).toBe(false);
  });

  it("follows its team's content changes", () => {
    renderEditor();
    expect(props().refreshKey).toBe(0);
    const changed = new Set([FILE]);
    act(() =>
      useFileRefreshStore.setState({
        contentRefreshKeys: { "/orgs/acme": 4 },
        lastChangedContextFile: { "/orgs/acme": changed },
      }),
    );
    expect(props().refreshKey).toBe(4);
    expect(props().changedPaths).toBe(changed);
  });
});
