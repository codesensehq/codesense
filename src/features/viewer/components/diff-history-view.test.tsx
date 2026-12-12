// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import type { ReactNode } from "react";

import type { SourceCommitGraphEntry } from "@/features/git-sync/lib/types";

const graphMock = vi.fn();
const changesetMock = vi.fn();
vi.mock("../lib/use-source-diff", () => ({
  useSourceCommitGraph: (...a: unknown[]) => graphMock(...a),
  useSourceChangeset: (...a: unknown[]) => changesetMock(...a),
}));

// The real layout runs in a worker; use the pure layout function synchronously so a merge
// really draws its lanes.
vi.mock("@/shared/lib/commit-graph/use-async-graph-layout", async () => {
  const { layoutCommitGraph } = await import("@/shared/lib/commit-graph/layout");
  return {
    useAsyncGraphLayout: (input: Parameters<typeof layoutCommitGraph>[0]) => ({
      layout: layoutCommitGraph(input),
      layoutPending: false,
      layoutFailed: false,
      layoutRefreshing: false,
      retryLayout: vi.fn(),
    }),
  };
});

// happy-dom has no layout, so a real virtualizer would mount no rows.
vi.mock("@/shared/components/virtual-list", () => ({
  VirtualList: ({
    items,
    renderItem,
  }: {
    items: unknown[];
    renderItem: (item: unknown, vr: unknown) => ReactNode;
  }) => (
    <div>
      {items.map((it, i) => (
        <div key={i}>{renderItem(it, { index: i })}</div>
      ))}
    </div>
  ),
}));

import { DiffHistoryView } from "./diff-history-view";

const entry = (sha: string, parents: string[]): SourceCommitGraphEntry => ({
  sha,
  shortSha: sha.slice(0, 7),
  parents,
  refs: [],
  subject: `subject ${sha}`,
  author: "t",
  committedAt: 0,
});

// merge m has two parents (a, b); both fork from root.
const entries = [
  {
    ...entry("mmmmmmm0", ["aaaaaaa1", "bbbbbbb2"]),
    refs: [
      { name: "HEAD", kind: "head" as const },
      { name: "feat/x", kind: "local" as const },
    ],
  },
  entry("aaaaaaa1", ["rrrrrrr3"]),
  entry("bbbbbbb2", ["rrrrrrr3"]),
  entry("rrrrrrr3", []),
];

beforeEach(() => {
  vi.clearAllMocks();
  changesetMock.mockReturnValue({ files: null, loading: true, error: null, reload: vi.fn() });
  graphMock.mockReturnValue({
    entries,
    loading: false,
    loadingMore: false,
    error: null,
    hasMore: false,
    loadMore: vi.fn(),
  });
});

const local = { kind: "local", cwd: "/folder" } as const;

describe("DiffHistoryView", () => {
  it("puts the working-tree row on top of the commits", () => {
    render(<DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />);
    const rows = screen.getAllByTestId(/^commit-row-/).map((r) => r.dataset.testid);
    expect(rows[0]).toBe("commit-row-working");
    expect(rows).toHaveLength(entries.length + 1);
    expect(screen.getByTestId("commit-row-working")).toHaveAttribute("aria-pressed", "true");
  });

  it("draws two lanes for a merge", () => {
    render(<DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />);
    const svg = screen.getByTestId("commit-row-mmmmmmm0").querySelector("svg");
    expect(Number(svg?.getAttribute("width"))).toBeGreaterThanOrEqual(28);
    // the merge node reaches both parent lanes
    expect(svg?.querySelectorAll("line").length).toBeGreaterThanOrEqual(2);
  });

  it("reports a picked commit and the working-tree row", () => {
    const onSelect = vi.fn();
    render(<DiffHistoryView repo={local} selected="aaaaaaa1" onSelect={onSelect} narrow={false} />);
    expect(screen.getByTestId("commit-row-aaaaaaa1")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("commit-row-bbbbbbb2"));
    expect(onSelect).toHaveBeenLastCalledWith("bbbbbbb2");
    fireEvent.click(screen.getByTestId("commit-row-working"));
    expect(onSelect).toHaveBeenLastCalledWith(null);
  });

  it("says history isn't available for a remote folder and reads no graph", () => {
    render(
      <DiffHistoryView
        repo={{ kind: "remote", machineId: "m", handle: "h" }}
        selected={null}
        onSelect={vi.fn()}
        narrow={false}
      />,
    );
    expect(screen.getByText("History isn't available for remote folders yet")).toBeInTheDocument();
    expect(graphMock).not.toHaveBeenCalled();
  });

  it("narrow drops the sha column but keeps the subject", () => {
    const { rerender } = render(
      <DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />,
    );
    expect(screen.getByText(/· mmmmmmm$/)).toBeInTheDocument();
    rerender(<DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow />);
    expect(screen.queryByText(/mmmmmmm$/)).not.toBeInTheDocument();
    expect(screen.getByText("subject mmmmmmm0")).toBeInTheDocument();
    expect(screen.getByTestId("diff-history-view")).toHaveAttribute("data-narrow", "true");
  });

  it("shows the working changes' totals, and hides the row when there are none", () => {
    changesetMock.mockReturnValue({
      files: [
        { path: "a" },
        { path: "b" },
        { path: "c" },
        { path: "d" },
        { path: "e" },
        { path: "f", added: 103, removed: 46 },
      ],
      loading: false,
      error: null,
    });
    const { rerender } = render(
      <DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />,
    );
    expect(screen.getByText("Working changes")).toBeInTheDocument();
    expect(screen.getByText(/6 files · \+103 −46 · not committed/)).toBeInTheDocument();
    changesetMock.mockReturnValue({ files: [], loading: false, error: null });
    rerender(
      <DiffHistoryView repo={local} selected="aaaaaaa1" onSelect={vi.fn()} narrow={false} />,
    );
    expect(screen.queryByTestId("commit-row-working")).not.toBeInTheDocument();
    expect(screen.getByTestId("commit-row-aaaaaaa1")).toBeInTheDocument();
  });

  it("marks a merge commit, names the lanes, and keeps rows 40 px", () => {
    render(<DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />);
    expect(screen.getByTestId("commit-row-mmmmmmm0")).toHaveAttribute("data-merge", "true");
    expect(screen.getByTestId("commit-row-aaaaaaa1")).not.toHaveAttribute("data-merge");
    expect(screen.getByTestId("commit-graph-legend")).toHaveTextContent("All branches");
    expect(screen.getByTestId("commit-graph-legend")).toHaveTextContent("feat/x");
    expect(screen.getByTestId("commit-row-aaaaaaa1").querySelector("svg")).toHaveAttribute(
      "height",
      "40",
    );
  });

  it("reads a HEAD no branch points at as detached", () => {
    graphMock.mockReturnValue({
      ...graphMock(),
      entries: [{ ...entry("ddddddd9", []), refs: [{ name: "HEAD", kind: "head" as const }] }],
    });
    render(<DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />);
    expect(screen.getByText("HEAD (detached)")).toBeInTheDocument();
  });

  it("keeps the working changes row while the graph loads or fails", () => {
    graphMock.mockReturnValue({ ...graphMock(), entries: [], loading: true });
    const { rerender } = render(
      <DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />,
    );
    expect(screen.getByRole("button", { name: /Working changes/ })).toBeInTheDocument();
    graphMock.mockReturnValue({ ...graphMock(), entries: [], loading: false, error: "boom" });
    rerender(<DiffHistoryView repo={local} selected={null} onSelect={vi.fn()} narrow={false} />);
    expect(screen.getByRole("button", { name: /Working changes/ })).toBeInTheDocument();
    expect(screen.getByTestId("commit-graph-error")).toBeInTheDocument();
  });
});
