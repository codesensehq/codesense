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

// The Files list has no quick look: a changed file's click opens its Changes in a tile, and Space
// on a file row is the row's own press; and a typed search finds files across every workspace,
// not only in the folder the list is drilled into.

const TEAM = "acme:platform";

const opens = vi.hoisted(() => ({ change: vi.fn((..._: unknown[]) => true) }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  tileKeysOn: () => true,
  openChangeInTiles: opens.change,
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
  opens.change.mockClear();
  resetContextGitStoreForTests();
  useViewerStore.setState({ navLens: {}, statusNavExpandedPaths: { [TEAM]: ["/ctx/research"] } });
});

describe("a file in the Files list, with no quick look", () => {
  it("a click on a changed file in Changes opens its Changes in a tile, as a preview", () => {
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
    expect(opens.change).toHaveBeenCalledWith(TEAM, "/ctx", "/ctx/decisions.md", {
      preview: true,
    });
  });

  it("Space on a file row is the row's own press: nothing takes it away", () => {
    renderNav();
    const row = fileButton("/ctx/decisions.md");
    fireEvent.focus(row);
    expect(fireEvent.keyDown(row, { key: " " })).toBe(true);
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
