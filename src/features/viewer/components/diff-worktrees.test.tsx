// SPDX-License-Identifier: MIT
/**
 * A diff tile's worktrees in the app: the provider reads the story from the worktree roster and
 * hands the story's worktrees to the diff body and its bar, with no row list made by hand.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useViewerStore } from "@/shared/stores/viewer-store";
import { useWorktreeRosterStore } from "@/features/viewer/stores/worktree-roster-store";
import type { WorktreeRow } from "@/tauri/commands";

import { DiffTileBody } from "./diff-tile-body";
import { DiffWorktreesProvider, storyOfDiffWorktree, workspaceDiffRow } from "./diff-worktrees";
import { useDiffWorktrees } from "./tile-tab-faces";

const PLACE = { team: null };

vi.mock("@/features/git-sync/lib/publish-set-source", () => ({
  getPublishSet: vi.fn(() => new Promise(() => {})),
}));
vi.mock("@/features/git-sync/lib/source-redline-source", () => ({
  sourceChangeset: vi.fn(() => new Promise(() => {})),
  sourceCommitGraph: vi.fn(() => new Promise(() => {})),
}));
const reads = vi.hoisted(() => ({ repos: [] as unknown[] }));
vi.mock("../lib/use-source-diff", () => ({
  useSourceChangeset: (repo: unknown, _base: unknown, enabled: boolean) => {
    reads.repos.push(repo);
    const files = enabled ? [{ path: "README.md", status: "modified" }] : null;
    return { files, loading: false, error: null, reload: () => {} };
  },
  useSourceCommitGraph: () => ({
    entries: [],
    loading: false,
    loadingMore: false,
    error: null,
    hasMore: false,
    loadMore: () => {},
  }),
  useSourceFileRedline: () => ({
    redline: { binary: false, status: "modified", before: "a", after: "b" },
    error: null,
  }),
  useSourceCommitChangeset: () => ({ files: null, loading: false, error: null }),
  useSourceCommitRedline: () => ({ redline: null, error: null }),
}));
vi.mock("../lib/use-diff-folder-facts", () => ({
  useDiffFolderFacts: () => ({ branch: null, base: null }),
}));
vi.mock("./source-diff-overlay", () => ({
  SourceDiffPane: (p: { filePath: string }) => <div data-testid="diff-pane">{p.filePath}</div>,
}));

const base = { dirty: false, repoPath: "/src", liveCliSession: false };
const CONTEXT = {
  ...base,
  kind: "context",
  workspaceKey: "ctx",
  path: "/ctx/wt/demo-63",
  branch: "ctx/DEMO-63",
  id: "cw_63",
  name: "DEMO-63",
  orgSlug: "acme",
  team: "core",
} as unknown as WorktreeRow;
const SOURCE = {
  ...base,
  kind: "story",
  workspaceKey: "DEMO-63",
  path: "/src/wt/demo-63-simplify",
  branch: "feat/demo-63",
  storyId: "DEMO-63",
  orgSlug: "acme",
} as unknown as WorktreeRow;

function Rows() {
  return (
    <ul>
      {useDiffWorktrees().map((row) => (
        <li key={row.id}>{`${row.kind}:${row.id}`}</li>
      ))}
    </ul>
  );
}

beforeEach(() => {
  reads.repos = [];
  useWorktreeRosterStore.setState({ rows: [CONTEXT, SOURCE] });
});

describe("DiffWorktreesProvider", () => {
  it("finds a diff's story from its context or source worktree", () => {
    const rows = [CONTEXT, SOURCE];
    expect(storyOfDiffWorktree(rows, {}, { kind: "context", id: "cw_63" })).toBe("DEMO-63");
    expect(storyOfDiffWorktree(rows, {}, { kind: "source", id: "demo-63-simplify" })).toBe(
      "DEMO-63",
    );
    expect(storyOfDiffWorktree(rows, {}, { kind: "source", id: "gone" })).toBeNull();
  });

  it("hands the story's worktrees down, each named as its diff key names it", () => {
    render(
      <DiffWorktreesProvider tileKey="diff:context:cw_63">
        <Rows />
      </DiffWorktreesProvider>,
    );
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "context:cw_63",
      "source:demo-63-simplify",
    ]);
  });

  it("lets a diff body read its worktree with no rows made by hand", () => {
    render(
      <DiffWorktreesProvider tileKey="diff:source:demo-63-simplify">
        <DiffTileBody
          tileKey="diff:source:demo-63-simplify"
          context={{ visible: true, reportLoading: vi.fn() }}
          place={PLACE}
        />
      </DiffWorktreesProvider>,
    );
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("README.md");
    expect(reads.repos.at(-1)).toEqual({ kind: "local", cwd: "/src/wt/demo-63-simplify" });
  });

  it("shows a worktree no story owns as one row made from the open workspace", () => {
    const workspaces = {
      acme: [{ id: "w-notes", kind: "generic", cwd: "/work/notes", status: "ready" }],
    } as never;
    expect(workspaceDiffRow([], workspaces, { kind: "source", id: "notes" })).toMatchObject({
      kind: "source",
      id: "notes",
      repo: { kind: "local", cwd: "/work/notes" },
    });
    expect(workspaceDiffRow([], workspaces, { kind: "source", id: "other" })).toBeNull();
    useViewerStore.setState({ workspaces });
    render(
      <DiffWorktreesProvider tileKey="diff:source:notes">
        <DiffTileBody
          tileKey="diff:source:notes"
          context={{ visible: true, reportLoading: vi.fn() }}
          place={PLACE}
        />
      </DiffWorktreesProvider>,
    );
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("README.md");
    expect(reads.repos.at(-1)).toEqual({ kind: "local", cwd: "/work/notes" });
  });

  it("passes any other tile's children through", () => {
    render(
      <DiffWorktreesProvider tileKey="notes:scratch">
        <Rows />
      </DiffWorktreesProvider>,
    );
    expect(screen.queryAllByRole("listitem")).toEqual([]);
  });
});
