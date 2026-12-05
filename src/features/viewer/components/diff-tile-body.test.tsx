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
  selection: [] as unknown[][],
  files: [] as Record<string, unknown>[] | null,
  error: null as string | null,
  facts: { branch: "feat/x" as string | null, base: "main" as string | null },
}));
vi.mock("../lib/use-diff-selection", async () => {
  const { useState } = await import("react");
  return {
    useDiffSelection: (...args: unknown[]) => {
      reads.selection.push(args);
      const [picked, setPicked] = useState<string | null>(null);
      return {
        files: reads.error ? null : reads.files,
        loading: false,
        error: reads.error,
        file: picked,
        selectFile: setPicked,
        redline: { binary: false, status: "modified", before: "a", after: "b" },
        redlineError: null,
      };
    },
  };
});
vi.mock("./diff-history-view", () => ({
  DiffHistoryView: (p: {
    selected: string | null;
    onSelect: (sha: string | null) => void;
    narrow: boolean;
  }) => (
    <div data-testid="history" data-selected={String(p.selected)} data-narrow={String(p.narrow)}>
      <button type="button" onClick={() => p.onSelect(null)}>
        Working changes
      </button>
      <button type="button" onClick={() => p.onSelect("abc1234567")}>
        Commit abc1234
      </button>
    </div>
  ),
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
  reads.selection = [];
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
  it("diffs a folder no story owns, the first changed file shown", () => {
    widthOf(1200);
    body();
    expect(reads.selection.at(-1)).toEqual([row.repo, null, undefined, 0]);
    // Grouped by folder, the first group's first file.
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("README.md");
    expect(screen.getByText("src")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("src/a.ts"));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
  });

  it("names the folder, its branch, what it compares and the totals", () => {
    widthOf(1200);
    body();
    const header = screen.getByText("demo").parentElement!;
    expect(header).toHaveTextContent("feat/x");
    expect(header).toHaveTextContent("working changes vs main");
    expect(header).toHaveTextContent("3 files +11 −5");
  });

  it("names a picked commit against its parent, and the files column says so", () => {
    widthOf(1200);
    body();
    fireEvent.click(screen.getByRole("button", { name: "Commit abc1234" }));
    expect(reads.selection.at(-1)?.[1]).toBe("abc1234567");
    const header = screen.getByText("demo").parentElement!;
    expect(header).toHaveTextContent("abc1234 vs its parent");
    expect(screen.getByText("Files in abc1234")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Working changes" }));
    expect(reads.selection.at(-1)?.[1]).toBeNull();
    expect(screen.getByText("Working changes", { selector: "span" })).toBeInTheDocument();
  });

  it("shows a detached HEAD as one", () => {
    widthOf(1200);
    reads.facts = { branch: "detached", base: "main" };
    body();
    expect(screen.getByText("demo").parentElement).toHaveTextContent("HEAD (detached)");
  });

  it("badges each file M, A, D or R with its line counts", () => {
    widthOf(1200);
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
    widthOf(1200);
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

  it("follows the tile's menu: split, wrap and refresh", () => {
    widthOf(1200);
    body();
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-inline", "true");
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-wrap", "false");
    act(() => setDiffTilePrefs(KEY, { inline: false, wrap: true }));
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-inline", "false");
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-wrap", "true");
    act(() => refreshDiffTile(KEY));
    expect(reads.selection.at(-1)?.[3]).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(reads.selection.at(-1)?.[3]).toBe(2);
  });
});

describe("DiffTileBody's states", () => {
  it("says it is loading, never an empty tile", () => {
    widthOf(1200);
    reads.files = null;
    body();
    expect(screen.getByRole("status")).toHaveTextContent("Loading the changes…");
  });

  it("says nothing changed and where the folder stands, the history still shown", () => {
    widthOf(1200);
    reads.files = [];
    body();
    expect(screen.getByRole("status")).toHaveTextContent("Nothing changed");
    expect(screen.getByRole("status")).toHaveTextContent("demo on feat/x matches main");
    expect(screen.getByTestId("history")).toBeInTheDocument();
  });

  it("drops the branch from that line when it is unknown", () => {
    widthOf(1200);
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

  it("shows a git error with the message, Try again and Copy details", () => {
    reads.error = "the machine is offline";
    body();
    expect(screen.getByRole("alert")).toHaveTextContent("the machine is offline");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reads.selection.at(-1)?.[3]).toBe(1);
    expect(screen.getByRole("button", { name: "Copy details" })).toBeInTheDocument();
  });

  it("says plainly when it can't find the folder", () => {
    useWorktreeRosterStore.setState({ rows: [], error: null });
    body({ rows: [], tileKey: "diff:source:other" });
    expect(screen.getByRole("status")).toHaveTextContent("Can't find this folder");
    expect(screen.getByRole("status")).not.toHaveTextContent("story");
  });
});

describe("DiffTileBody's widths", () => {
  const list = () => screen.queryByRole("list", { name: "Changed files" });

  it("is three columns from 1100 px: history, files and diff", () => {
    widthOf(1100);
    body();
    expect(screen.getByTestId("history")).toHaveAttribute("data-narrow", "false");
    expect(list()).toBeInTheDocument();
    expect(screen.getByTestId("diff-pane")).toBeInTheDocument();
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-wrap", "false");
  });

  it("is two columns under 1100 px, history above the files, with the lines wrapped", () => {
    widthOf(800);
    body();
    const history = screen.getByTestId("history");
    expect(
      history.compareDocumentPosition(list()!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(history.closest(".w-72")).toBe(list()!.closest(".w-72"));
    expect(screen.getByTestId("diff-pane")).toHaveAttribute("data-wrap", "true");
  });

  it("is one step at a time under 560 px: history, files, then diff, each with a way back", () => {
    widthOf(400);
    body();
    expect(screen.getByTestId("history")).toHaveAttribute("data-narrow", "true");
    expect(list()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Commit abc1234" }));
    expect(screen.queryByTestId("history")).toBeNull();
    expect(screen.getByText("Files in abc1234")).toBeInTheDocument();
    fireEvent.click(screen.getByTitle("src/a.ts"));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
    expect(list()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next file" }));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/b.ts");
    fireEvent.click(screen.getByRole("button", { name: "Files" }));
    expect(screen.queryByTestId("diff-pane")).toBeNull();
    expect(list()).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(screen.getByTestId("history")).toBeInTheDocument();
  });

  it("is narrow in an XS tile whatever it measures", () => {
    widthOf(1200);
    body({ xs: true });
    expect(screen.queryByTestId("diff-pane")).toBeNull();
    expect(screen.getByTestId("history")).toBeInTheDocument();
  });

  it("has no history for a folder on a machine: its files, then its diff", () => {
    widthOf(400);
    const remote: DiffWorktreeRow = {
      ...row,
      machine: "m1",
      repo: { kind: "remote", machineId: "m1", handle: "h1" },
    };
    body({ rows: [remote] });
    expect(screen.queryByTestId("history")).toBeNull();
    expect(list()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
  });
});
