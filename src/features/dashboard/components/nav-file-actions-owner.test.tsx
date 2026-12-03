// SPDX-License-Identifier: MIT
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@/test-utils";
import { NavFileActionsOwner } from "./nav-file-actions-owner";
import { buildStoryRef, buildTree } from "@/shared/lib/pipeline-graph/test-fixtures/derived-tree";
import type { NavReadState, ReadStateKind } from "@/shared/lib/pipeline-graph/read-state";
import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";

vi.mock("@/features/shell/host-agent-menu", () => ({
  useHostAgentMenu: () => null,
  HostAgentRowMenu: () => null,
  HostAgentPopover: () => null,
}));
vi.mock("@/shared/lib/team-key", () => ({
  useActiveTeamKey: () => "acme:planning",
  getActiveTeamKey: () => "acme:planning",
  buildTeamKey: (orgSlug: string, teamName: string | null) => `${orgSlug}:${teamName ?? "_none"}`,
  NO_TEAM_SENTINEL: "_no_team:_none",
}));
const navLens = vi.hoisted((): Record<string, unknown> => ({}));
vi.mock("@/shared/stores/viewer-store", () => ({
  useViewerStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) =>
      selector({
        navLens,
        statusNavExpandedPaths: {},
        toggleStatusNavExpanded: vi.fn(),
        statusNavPinnedPaths: {},
        toggleStatusNavPinPersonal: vi.fn(),
      }),
    {
      subscribe: () => () => {},
      getState: () => ({
        toggleStatusNavExpanded: vi.fn(),
        toggleStatusNavPinPersonal: vi.fn(),
        readViewState: () => undefined,
        captureViewState: () => {},
      }),
    },
  ),
}));

const state = (kind: ReadStateKind): NavReadState => ({
  kind,
  reading: kind === "cold" || kind === "partial" || kind === "refreshing",
  stalled: false,
  failure: null,
  source: "team",
  retry: vi.fn(),
});

function renderNav(tree: DerivedPipelineTree, readState: NavReadState | null) {
  return render(
    <NavFileActionsOwner
      tree={tree}
      repoPath="/repo"
      rootPath="/repo"
      teamKey="acme:planning"
      selectedPath={null}
      onFileSelect={vi.fn()}
      readState={readState}
    />,
  );
}
const filter = (value: string) =>
  fireEvent.change(screen.getByTestId("left-nav-search-input"), { target: { value } });
const empty = buildTree("", { absoluteDirPath: "/repo" });
const someStories = buildTree("", {
  absoluteDirPath: "/repo",
  stories: [buildStoryRef("alpha.md", { absolutePath: "/repo/alpha.md", status: "todo" })],
});

describe("the file list while it is read", () => {
  it.each(["cold", "failedEmpty"] as const)("%s: no empty words and no New file", (kind) => {
    renderNav(empty, state(kind));
    expect(screen.queryByTestId("left-nav-empty")).toBeNull();
    expect(screen.queryByText("Nothing here yet")).toBeNull();
    expect(screen.queryByRole("button", { name: "New file" })).toBeNull();
  });

  it("a filter with no hit mid-read says More matches may appear, not Nothing matches", async () => {
    renderNav(someStories, state("partial"));
    filter("zeta");
    expect(await screen.findByText("More matches may appear")).toBeInTheDocument();
    expect(screen.queryByText(/Nothing matches/)).toBeNull();
    expect(screen.queryByTestId("left-nav-empty")).toBeNull();
  });

  it("a filtered list mid-read ends with More matches may appear", async () => {
    renderNav(someStories, state("stopped"));
    filter("alp");
    await waitFor(() => expect(screen.getByText("More matches may appear")).toBeInTheDocument());
    expect(screen.getByText("alpha")).toBeInTheDocument();
  });

  it("with no read state, Nothing matches returns", async () => {
    renderNav(someStories, null);
    filter("zeta");
    expect(await screen.findByTestId("left-nav-empty")).toHaveTextContent(
      'Nothing matches "zeta".',
    );
    expect(screen.queryByText("More matches may appear")).toBeNull();
  });

  it("an empty read shows the list's empty block with New file", () => {
    renderNav(empty, state("empty"));
    const block = screen.getByTestId("left-nav-empty");
    expect(block).toHaveTextContent("No files in planning yet");
    expect(block).toHaveTextContent("Files you and your agents write show up here.");
    expect(screen.getByRole("button", { name: "New file" })).toBeInTheDocument();
  });

  it("an empty private read says nothing private yet, not the team's empty words", () => {
    navLens["acme:planning"] = { source: { kind: "private" } };
    try {
      renderNav(empty, { ...state("empty"), source: "private" });
      const block = screen.getByTestId("left-nav-empty");
      expect(block).toHaveTextContent("Nothing private in acme yet.");
      expect(block).not.toHaveTextContent("No files in planning yet");
    } finally {
      delete navLens["acme:planning"];
    }
  });

  it("the list is aria-busy only while reading", () => {
    const { rerender } = renderNav(someStories, state("partial"));
    expect(screen.getByRole("list")).toHaveAttribute("aria-busy", "true");
    rerender(
      <NavFileActionsOwner
        tree={someStories}
        repoPath="/repo"
        rootPath="/repo"
        teamKey="acme:planning"
        selectedPath={null}
        onFileSelect={vi.fn()}
        readState={state("stopped")}
      />,
    );
    expect(screen.getByRole("list")).not.toHaveAttribute("aria-busy");
  });
});
