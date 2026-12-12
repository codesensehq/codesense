// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@/test-utils";

import { PipelineStatusNav } from "./pipeline-status-nav";
import { buildTree } from "@/shared/lib/pipeline-graph/test-fixtures/derived-tree";
import { installTerminalLayoutHarness } from "@/test/terminal-layout-harness";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  resetContextGitStoreForTests,
  useContextGitStore,
} from "@/features/git-sync/store/use-context-git-store";

// The Files list with tiles on peeks in the quick view: a changed file's Changes from the
// Changes view, Space on a file row, and the peek following focus; and a typed search finds files
// across every workspace, not only in the folder the list is drilled into.

const TEAM = "acme:platform";

const peeks = vi.hoisted(() => ({
  change: vi.fn((..._: unknown[]) => true),
  file: vi.fn((..._: unknown[]) => true),
  follow: vi.fn(),
}));
vi.mock("@/features/viewer/lib/quick-view-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/quick-view-store")>()),
  peekTeamChange: peeks.change,
  peekTeamFile: peeks.file,
  followPeek: peeks.follow,
}));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => true,
}));
vi.mock("@/shared/lib/send-to-terminal", () => ({ sendTextToTerminal: vi.fn() }));
vi.mock("@/shared/lib/team-key", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/shared/lib/team-key")>();
  return { ...actual, useActiveTeamKey: () => TEAM, getActiveTeamKey: () => TEAM };
});
vi.mock("@/tauri/commands", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/tauri/commands")>();
  return {
    ...actual,
    listDirectory: () => Promise.resolve([]),
    getTeamNavPins: () => Promise.resolve([]),
  };
});
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

installTerminalLayoutHarness();

const research = () =>
  buildTree("research", {
    dirPath: "research",
    absoluteDirPath: "/ctx/research",
    docs: [{ fileName: "plan.md", filePath: "/ctx/research/plan.md" }],
  });
const full = () =>
  buildTree("root", {
    absoluteDirPath: "/ctx",
    docs: [{ fileName: "decisions.md", filePath: "/ctx/decisions.md" }],
    subEpics: [research()],
  });

const renderNav = (over: Partial<React.ComponentProps<typeof PipelineStatusNav>> = {}) =>
  render(
    <PipelineStatusNav
      teamKey={TEAM}
      tree={full()}
      repoPath="/ctx"
      rootPath="/ctx"
      selectedPath={null}
      onFileSelect={() => {}}
      {...over}
    />,
  );
const fileButton = (path: string) =>
  document.querySelector<HTMLElement>(`[data-filepath="${path}"] button`)!;

beforeEach(() => {
  peeks.change.mockClear();
  peeks.file.mockClear();
  peeks.follow.mockClear();
  resetContextGitStoreForTests();
  useViewerStore.setState({ navLens: {}, statusNavExpandedPaths: { [TEAM]: ["/ctx/research"] } });
});

describe("peeking from the Files list", () => {
  it("a click on a changed file in Changes peeks its Changes", () => {
    const change = { absPath: "/ctx/decisions.md", relPath: "decisions.md", kind: "modified" };
    useContextGitStore.getState().put(TEAM, {
      orgRoot: "/org",
      changes: [change as never],
      byPath: new Map([[change.absPath, change as never]]),
      status: null,
      loading: false,
      historyMoves: 0,
    });
    useViewerStore.getState().setNavLens(TEAM, { view: "changes" });
    renderNav();
    fireEvent.click(screen.getByText("decisions"));
    expect(peeks.change).toHaveBeenCalledWith(TEAM, "/ctx/decisions.md", "/ctx");
  });

  it("Space on a file row toggles its peek, and focus moving to a row follows a shown peek", () => {
    renderNav();
    const row = fileButton("/ctx/decisions.md");
    fireEvent.focus(row);
    expect(peeks.follow).toHaveBeenCalledWith(TEAM, "/ctx/decisions.md");
    fireEvent.keyDown(row, { key: " " });
    expect(peeks.file).toHaveBeenCalledWith(TEAM, "/ctx/decisions.md");
  });
});

describe("searching Files", () => {
  it("finds a file across every workspace while the list is drilled into one folder", () => {
    renderNav({ tree: research(), scopeTree: full(), isDrilledIn: true });
    expect(document.querySelector('[data-filepath="/ctx/decisions.md"]')).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Filter files in the nav" }), {
      target: { value: "decisions" },
    });
    expect(document.querySelector('[data-filepath="/ctx/decisions.md"]')).not.toBeNull();
  });
});
