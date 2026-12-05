// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { tileSizeClass } from "@/shared/tiling/size-class";
import { TileSizeClassContext } from "@/shared/tiling/use-tile-size-class";

import { refreshDiffTile, setDiffTilePrefs } from "../lib/diff-tile-prefs";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import { DiffTileBody, diffNavigatorOf, isNotRepoError } from "./diff-tile-body";
import { DiffWorktreesContext, type DiffWorktreeRow } from "./tile-tab-faces";

const PLACE = { team: null };

const reads = vi.hoisted(() => ({
  changeset: [] as unknown[][],
  redline: [] as unknown[][],
  files: [] as Record<string, unknown>[] | null,
  error: null as string | null,
  facts: { branch: "feat/x" as string | null, base: "main" as string | null },
}));
vi.mock("../lib/use-source-diff", () => ({
  useSourceChangeset: (...args: unknown[]) => {
    reads.changeset.push(args);
    return {
      files: args[2] && !reads.error ? reads.files : null,
      loading: false,
      error: reads.error,
      reload: () => {},
    };
  },
  useSourceFileRedline: (...args: unknown[]) => {
    reads.redline.push(args);
    return { redline: { binary: false, status: "modified", before: "a", after: "b" }, error: null };
  },
}));
vi.mock("../lib/use-diff-folder-facts", () => ({ useDiffFolderFacts: () => reads.facts }));
const nav = vi.hoisted(() => ({ next: vi.fn(), prev: vi.fn(), currentLine: () => 1 }));
vi.mock("./source-diff-overlay", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    SourceDiffPane: (p: any) => {
      useImperativeHandle(p.navRef, () => nav);
      return (
        <div data-testid="diff-pane" data-inline={String(p.inline)} data-wrap={String(p.wordWrap)}>
          {p.filePath}
        </div>
      );
    },
  };
});

const row: DiffWorktreeRow = {
  kind: "source",
  id: "demo",
  branch: "",
  files: null,
  path: "/home/me/code/demo",
  repo: { kind: "local", cwd: "/home/me/code/demo" },
};
const KEY = "diff:source:demo";

function body({ visible = true, rows = [row], tileKey = KEY, xs = false } = {}) {
  return render(
    <TileSizeClassContext.Provider value={tileSizeClass({ width: xs ? 300 : 900, height: 800 })}>
      <DiffWorktreesContext.Provider value={rows}>
        <DiffTileBody
          tileKey={tileKey}
          context={{ visible, reportLoading: vi.fn() }}
          place={PLACE}
        />
      </DiffWorktreesContext.Provider>
    </TileSizeClassContext.Provider>,
  );
}

/** Makes the body measure this wide. */
function widthOf(width: number) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width,
    height: 600,
  } as DOMRect);
}

beforeEach(() => {
  reads.changeset = [];
  reads.redline = [];
  reads.error = null;
  reads.facts = { branch: "feat/x", base: "main" };
  reads.files = [
    { path: "README.md", status: "modified", added: 1, removed: 1 },
    { path: "src/a.ts", status: "added", added: 10, removed: 0 },
    { path: "src/b.ts", status: "deleted", added: 0, removed: 4 },
  ];
  setDiffTilePrefs(KEY, { inline: true, wrap: false, refresh: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe("DiffTileBody", () => {
  it("diffs a folder no story owns against its base, the first changed file shown", () => {
    widthOf(900);
    body();
    expect(reads.changeset.at(-1)).toEqual([row.repo, undefined, true, 0]);
    // Grouped by folder, the first group's first file.
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("README.md");
    expect(screen.getByText("src")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("src/a.ts"));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
    expect(reads.redline.at(-1)?.slice(0, 2)).toEqual([row.repo, "src/a.ts"]);
  });

  it("names the folder, its branch and base, and totals the changes", () => {
    widthOf(900);
    body();
    const header = screen.getByText("demo").parentElement!;
    expect(header).toHaveTextContent("demo");
    expect(header).toHaveTextContent("feat/x");
    expect(header).toHaveTextContent("vs main");
    expect(header).toHaveTextContent("3 files +11 −5");
  });

  it("badges each file M, A, D or R with its line counts", () => {
    widthOf(900);
    reads.files = [
      ...(reads.files ?? []),
      { path: "docs/new.md", status: "added", renamedFrom: "docs/old.md", added: 0, removed: 0 },
    ];
    body();
    expect(screen.getAllByRole("img", { name: "Modified" })).toHaveLength(1);
    expect(screen.getAllByRole("img", { name: "Added" })).toHaveLength(1);
    expect(screen.getAllByRole("img", { name: "Deleted" })).toHaveLength(1);
    expect(screen.getAllByRole("img", { name: "Renamed" })).toHaveLength(1);
    expect(screen.getByTitle("src/a.ts")).toHaveTextContent("+10");
  });

  it("steps files with the toolbar and changes through the navigator", () => {
    widthOf(900);
    const { unmount } = body();
    fireEvent.click(screen.getByRole("button", { name: "Next file" }));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
    fireEvent.click(screen.getByRole("button", { name: "Previous file" }));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("README.md");
    diffNavigatorOf(KEY)?.next();
    expect(nav.next).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Previous change" }));
    expect(nav.prev).toHaveBeenCalled();
    unmount();
    expect(diffNavigatorOf(KEY)).toBeNull();
  });

  it("reads nothing while its tile does not show it", () => {
    body({ visible: false });
    expect(reads.changeset.every((args) => args[2] === false)).toBe(true);
  });

  it("follows the tile's menu: split, wrap and refresh", () => {
    widthOf(900);
    body();
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-inline", "true");
    act(() => setDiffTilePrefs(KEY, { inline: false, wrap: true }));
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-inline", "false");
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-wrap", "true");
    act(() => refreshDiffTile(KEY));
    expect(reads.changeset.at(-1)?.[3]).toBe(1);
  });
});

describe("DiffTileBody's states", () => {
  it("says it is loading, never an empty tile", () => {
    reads.files = null;
    body();
    expect(screen.getByRole("status")).toHaveTextContent("Loading the changes…");
  });

  it("says nothing changed, and where the folder stands", () => {
    reads.files = [];
    body();
    expect(screen.getByRole("status")).toHaveTextContent("Nothing changed");
    expect(screen.getByRole("status")).toHaveTextContent("demo on feat/x matches main");
  });

  it("drops the branch from that line when it is unknown", () => {
    reads.files = [];
    reads.facts = { branch: null, base: "main" };
    body();
    expect(screen.getByRole("status")).toHaveTextContent("demo matches main");
  });

  it("says a folder that isn't a repository isn't one", () => {
    reads.error = "open repo: could not find repository at '/home/me/code/demo'";
    body();
    expect(screen.getByRole("alert")).toHaveTextContent("This folder isn't a git repository");
    expect(isNotRepoError("boom")).toBe(false);
  });

  it("shows any other error as it is", () => {
    reads.error = "the machine is offline";
    body();
    expect(screen.getByRole("alert")).toHaveTextContent("the machine is offline");
  });

  it("says plainly when it can't find the folder", () => {
    useWorktreeRosterStore.setState({ rows: [], error: null });
    body({ rows: [], tileKey: "diff:source:other" });
    expect(screen.getByRole("status")).toHaveTextContent("Can't find this folder");
    expect(screen.getByRole("status")).not.toHaveTextContent("story");
  });
});

describe("DiffTileBody narrow", () => {
  it("shows the list only, a tapped file full-width, and ‹ Files back", () => {
    widthOf(400);
    body();
    expect(screen.queryByTestId("diff-pane")).toBeNull();
    fireEvent.click(screen.getByTitle("src/a.ts"));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
    expect(screen.queryByRole("list", { name: "Changed files" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next file" }));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/b.ts");
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    expect(screen.queryByTestId("diff-pane")).toBeNull();
    expect(screen.getByRole("list", { name: "Changed files" })).toBeInTheDocument();
  });

  it("is narrow in an XS tile whatever it measures", () => {
    widthOf(900);
    body({ xs: true });
    expect(screen.queryByTestId("diff-pane")).toBeNull();
  });

  it("is wide from 560 px: the list beside the diff", () => {
    widthOf(560);
    body();
    expect(screen.getByRole("list", { name: "Changed files" })).toBeInTheDocument();
    expect(screen.getByTestId("diff-pane")).toBeInTheDocument();
  });
});

describe("DiffTileBody's history switch", () => {
  it("switches between Changes and History", () => {
    widthOf(900);
    body();
    expect(screen.getByRole("button", { name: "Changes" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByRole("button", { name: "History" })).toHaveAttribute("aria-pressed", "true");
    // The working-tree row is selected: its changes show beside the history.
    expect(screen.getByTestId("diff-pane")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Changes" }));
    expect(screen.getByRole("list", { name: "Changed files" })).toBeInTheDocument();
  });
});
