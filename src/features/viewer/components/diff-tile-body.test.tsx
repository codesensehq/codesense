// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { tileSizeClass } from "@/shared/tiling/size-class";
import { TileSizeClassContext } from "@/shared/tiling/use-tile-size-class";

import { DiffTileBody, diffNavigatorOf } from "./diff-tile-body";
import { DiffWorktreesContext, type DiffWorktreeRow } from "./tile-tab-faces";

const PLACE = { team: null };

const reads = vi.hoisted(() => ({
  changeset: [] as unknown[][],
  redline: [] as unknown[][],
  files: [] as { path: string; status: string }[] | null,
}));
vi.mock("../lib/use-source-diff", () => ({
  useSourceChangeset: (...args: unknown[]) => {
    reads.changeset.push(args);
    return { files: args[2] ? reads.files : null, loading: false, error: null, reload: () => {} };
  },
  useSourceFileRedline: (...args: unknown[]) => {
    reads.redline.push(args);
    return { redline: { binary: false, status: "modified", before: "a", after: "b" }, error: null };
  },
}));
const nav = vi.hoisted(() => ({ next: vi.fn(), prev: vi.fn(), currentLine: () => 1 }));
vi.mock("./source-diff-overlay", async () => {
  const { useImperativeHandle } = await import("react");
  return {
    SourceDiffPane: (p: any) => {
      useImperativeHandle(p.navRef, () => nav);
      return <div data-testid="diff-pane">{p.filePath}</div>;
    },
  };
});

const row: DiffWorktreeRow = {
  kind: "context",
  id: "ctx-demo",
  branch: "ctx/DEMO-63",
  files: 2,
  path: "/home/me/code/ctx-demo",
  repo: { kind: "local", cwd: "/home/me/code/ctx-demo" },
  baseRef: "main",
};
const KEY = "diff:context:ctx-demo";

function body(visible = true, rows = [row], tileKey = KEY) {
  return render(
    <DiffWorktreesContext.Provider value={rows}>
      <DiffTileBody tileKey={tileKey} context={{ visible, reportLoading: vi.fn() }} place={PLACE} />
    </DiffWorktreesContext.Provider>,
  );
}

beforeEach(() => {
  reads.changeset = [];
  reads.redline = [];
  reads.files = [
    { path: "README.md", status: "modified" },
    { path: "src/a.ts", status: "added" },
  ];
});

describe("DiffTileBody", () => {
  it("diffs its worktree against its base and shows the first changed file", () => {
    body();
    expect(reads.changeset.at(-1)).toEqual([row.repo, "main", true, 0]);
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("README.md");
    fireEvent.click(screen.getByRole("button", { name: "src/a.ts" }));
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
    expect(reads.redline.at(-1)?.slice(0, 2)).toEqual([row.repo, "src/a.ts"]);
  });

  it("reads nothing while its tile does not show it", () => {
    body(false);
    expect(reads.changeset.every((args) => args[2] === false)).toBe(true);
  });

  it("hands its bar's ‹ › the shown file's change navigator", () => {
    const { unmount } = body();
    diffNavigatorOf(KEY)?.next();
    expect(nav.next).toHaveBeenCalled();
    unmount();
    expect(diffNavigatorOf(KEY)).toBeNull();
  });

  it("says it is loading until the changes read", () => {
    reads.files = null;
    body();
    expect(screen.getByRole("status")).toHaveTextContent("Loading changes…");
  });

  it("says so with no changes, or for a worktree that isn't the story's", () => {
    reads.files = [];
    const { unmount } = body();
    expect(screen.getByRole("status")).toHaveTextContent("No changes yet.");
    unmount();
    body(true, [row], "diff:source:other");
    expect(screen.getByRole("status")).toHaveTextContent("This worktree isn't one of the story's.");
  });
});

describe("DiffTileBody's small forms", () => {
  function sized(width: number, height = 800) {
    const ui = (w: number, h: number) => (
      <TileSizeClassContext.Provider value={tileSizeClass({ width: w, height: h })}>
        <DiffWorktreesContext.Provider value={[row]}>
          <DiffTileBody
            tileKey={KEY}
            context={{ visible: true, reportLoading: vi.fn() }}
            place={PLACE}
          />
        </DiffWorktreesContext.Provider>
      </TileSizeClassContext.Provider>
    );
    const view = render(ui(width, height));
    return { ...view, resize: (w: number, h: number) => view.rerender(ui(w, h)) };
  }
  const list = () => document.querySelector<HTMLElement>('ul[aria-label="Changed files"]')!;

  it.each([250, 319])("at %i px wide shows its file list only, full width", (width) => {
    sized(width);
    expect(list().className).toContain("flex-1");
    expect(screen.getByTestId("diff-pane").closest("[hidden]")).not.toBeNull();
  });

  it("at 250 px wide a file press shows its diff, and Files shows the list again", () => {
    sized(250);
    fireEvent.click(screen.getByRole("button", { name: "src/a.ts" }));
    expect(screen.getByTestId("diff-pane").closest("[hidden]")).toBeNull();
    expect(screen.getByTestId("diff-pane")).toHaveTextContent("src/a.ts");
    expect(list().hidden).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "‹ Files" }));
    expect(list().hidden).toBe(false);
    expect(screen.getByTestId("diff-pane").closest("[hidden]")).not.toBeNull();
  });

  it("at 320 px wide shows the list beside the diff", () => {
    sized(320);
    expect(list().className).toContain("w-56");
    expect(screen.getByTestId("diff-pane").closest("[hidden]")).toBeNull();
  });

  it("when short keeps its list beside the diff", () => {
    sized(800, 359);
    expect(list()).toBeTruthy();
    expect(screen.getByTestId("diff-pane").closest("[hidden]")).toBeNull();
  });

  it("growing back keeps the diff's node and the picked file", () => {
    const { resize } = sized(800);
    fireEvent.click(screen.getByRole("button", { name: "src/a.ts" }));
    const pane = screen.getByTestId("diff-pane");
    resize(300, 800);
    resize(800, 800);
    expect(screen.getByTestId("diff-pane")).toBe(pane);
    expect(pane).toHaveTextContent("src/a.ts");
  });
});
