// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DerivedPipelineTree } from "@/shared/lib/pipeline-graph/types";
import { tileSizeClass } from "@/shared/tiling/size-class";
import { TileSizeClassContext } from "@/shared/tiling/use-tile-size-class";

import { publishTeamTree, useTeamSurfaceStore } from "../lib/team-surface-store";
import { StoryTileBody } from "./story-tile-body";

const page = vi.hoisted(() => ({ props: null as any }));
vi.mock("@/features/dashboard/components/story-aware-markdown", () => ({
  StoryAwareMarkdown: (p: any) => {
    page.props = p;
    return <div data-testid="story-page" />;
  },
}));
vi.mock("./story-page-links", () => ({
  StoryPageLinks: (p: any) => (
    <nav
      data-testid="story-links"
      data-merged={String(p.merged)}
      data-view={p.view}
      data-tasks={p.tasks ? `${p.tasks.done}/${p.tasks.total}` : ""}
    >
      <button type="button" onClick={() => p.onView("tasks")}>
        Tasks
      </button>
      <button type="button" onClick={() => p.onView("overview")}>
        Overview
      </button>
    </nav>
  ),
}));
const files = vi.hoisted(() => ({ text: {} as Record<string, string>, reads: [] as string[] }));
vi.mock("@/tauri/commands", () => ({
  readFile: (path: string) => {
    files.reads.push(path);
    return Promise.resolve(files.text[path] ?? "");
  },
}));
vi.mock("@/shared/lib/pipeline-graph/resolve-story-file-path", () => ({
  storyFilePathFromTree: (tree: any, id: string) => tree.files[id] ?? null,
}));

const tree = (files: Record<string, string>) => ({ files }) as unknown as DerivedPipelineTree;
const context = { visible: true, reportLoading: vi.fn() };
const ORG_ROOT = "/home/me/code/acme";
const place = { orgRoot: ORG_ROOT, team: { org: "acme", team: "alpha" } };

beforeEach(() => {
  page.props = null;
  files.text = {};
  files.reads = [];
  context.reportLoading.mockClear();
  useTeamSurfaceStore.setState({ trees: {} });
});

describe("StoryTileBody", () => {
  it("opens the story's file as the team's story page", () => {
    publishTeamTree("acme:alpha", tree({ "DEMO-63": `${ORG_ROOT}/alpha/content/stories/demo.md` }));
    render(<StoryTileBody tileKey="story-page:DEMO-63" context={context} place={place} />);
    expect(page.props.hostTeamKey).toBe("acme:alpha");
    expect(page.props.filePath).toBe(`${ORG_ROOT}/alpha/content/stories/demo.md`);
    expect(page.props.teamContentPath).toBe(`${ORG_ROOT}/alpha/content`);
    // Outside a story workspace the page carries no Diff or Story lead links.
    expect(screen.queryByTestId("story-links")).toBeNull();
  });

  it("reads the story workspace's team, not the team on screen", () => {
    publishTeamTree("acme:alpha", tree({}));
    publishTeamTree("acme:beta", tree({ "DEMO-63": `${ORG_ROOT}/beta/content/demo.md` }));
    render(
      <StoryTileBody
        tileKey="story-page:DEMO-63"
        context={context}
        place={place}
        storyTeam={{ org: "acme", team: "beta" }}
      />,
    );
    expect(page.props.hostTeamKey).toBe("acme:beta");
  });

  it("inside its story workspace carries the Diff and Story lead links, merged by its stage", async () => {
    const path = `${ORG_ROOT}/beta/content/demo.md`;
    publishTeamTree("acme:beta", tree({ "DEMO-63": path }));
    files.text[path] = "---\nstatus: done\n---\n";
    render(
      <StoryTileBody
        tileKey="story-page:DEMO-63"
        context={context}
        place={place}
        storyTeam={{ org: "acme", team: "beta" }}
      />,
    );
    await act(async () => {});
    expect(screen.getByTestId("story-links").dataset.merged).toBe("true");
  });

  it("Tasks shows the story's tasks in place of the page, which stays mounted for Overview", async () => {
    const path = `${ORG_ROOT}/beta/content/demo.md`;
    publishTeamTree("acme:beta", tree({ "DEMO-63": path }));
    files.text[path] = "## Tasks / Subtasks\n\n- [x] 1. Tests (AC: 1)\n  - [ ] 1.1 Kit\n";
    render(
      <StoryTileBody
        tileKey="story-page:DEMO-63"
        context={context}
        place={place}
        storyTeam={{ org: "acme", team: "beta" }}
      />,
    );
    await act(async () => {});
    const links = screen.getByTestId("story-links");
    expect(links.dataset.view).toBe("overview");
    expect(links.dataset.tasks).toBe("1/2");
    expect(screen.queryByTestId("story-tasks")).toBeNull();
    const page = screen.getByTestId("story-page");
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    expect(links.dataset.view).toBe("tasks");
    const list = screen.getByTestId("story-tasks");
    expect([...list.querySelectorAll("li")].map((li) => li.textContent)).toEqual([
      "✓done1. Tests",
      "○open1.1 Kit",
    ]);
    expect(page.closest("[hidden]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Overview" }));
    expect(screen.getByTestId("story-page")).toBe(page);
    expect(page.closest("[hidden]")).toBeNull();
  });

  it("waits for the team's tree, then says when the story isn't there", () => {
    render(<StoryTileBody tileKey="story-page:DEMO-64" context={context} place={place} />);
    expect(context.reportLoading).toHaveBeenLastCalledWith(true);
    act(() => publishTeamTree("acme:alpha", tree({})));
    expect(context.reportLoading).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("status")).toHaveTextContent("DEMO-64 isn't in alpha's stories.");
    expect(page.props).toBeNull();
  });
});

describe("StoryTileBody's small forms", () => {
  const FILE = `${ORG_ROOT}/alpha/content/stories/demo.md`;
  const STORY = `---
type: story
status: in-progress
title: Narrow and short forms
---

# DEMO-63: Narrow and short forms

## Purpose

Give every tile a small form, so it stays readable when its cell is small and the phone view can reuse it.

## Tasks / Subtasks

- [x] 1. Failing tests first
- [ ] 2. The forms (AC: 1, 2)
`;
  beforeEach(() => {
    files.text[FILE] = STORY;
    publishTeamTree("acme:alpha", tree({ "DEMO-63": FILE }));
  });
  function sized(width: number, height: number) {
    const ui = (w: number, h: number) => (
      <TileSizeClassContext.Provider value={tileSizeClass({ width: w, height: h })}>
        <StoryTileBody tileKey="story-page:DEMO-63" context={context} place={place} />
      </TileSizeClassContext.Provider>
    );
    const view = render(ui(width, height));
    return { ...view, resize: (w: number, h: number) => view.rerender(ui(w, h)) };
  }
  const form = () => document.querySelector<HTMLElement>("[data-story-form]");

  it.each([250, 319])("at %i px wide shows title, stage and Purpose with More", async (width) => {
    sized(width, 800);
    expect(await screen.findByText("Narrow and short forms")).toBeTruthy();
    expect(form()?.dataset.storyForm).toBe("xs");
    expect(screen.getByText("in-progress")).toBeTruthy();
    expect(screen.getByText(/Give every tile a small form/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy();
    expect(screen.queryByText(/The forms/)).toBeNull();
    // The page stays mounted, hidden, so its frame never loads again.
    expect(screen.getByTestId("story-page").closest("[hidden]")).not.toBeNull();
  });

  it("More shows the whole Purpose", async () => {
    sized(300, 800);
    fireEvent.click(await screen.findByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Less" })).toBeTruthy();
    expect(screen.getByText(/Give every tile/).className).not.toContain("line-clamp");
  });

  it("at 359 px tall shows title, stage and the next step", async () => {
    sized(800, 359);
    expect(await screen.findByText("Narrow and short forms")).toBeTruthy();
    expect(form()?.dataset.storyForm).toBe("short");
    expect(screen.getByText("Next step")).toBeTruthy();
    expect(screen.getByText("2. The forms")).toBeTruthy();
    expect(screen.queryByText(/Give every tile/)).toBeNull();
  });

  it("at 320 px wide and 360 px tall is the full page, with no read", () => {
    sized(320, 360);
    expect(form()).toBeNull();
    expect(screen.getByTestId("story-page").closest("[hidden]")).toBeNull();
    expect(files.reads).toEqual([]);
  });

  it("growing back keeps the page's node: the form switches, the page never remounts", async () => {
    const { resize } = sized(1000, 800);
    const pageNode = screen.getByTestId("story-page");
    resize(300, 800);
    await screen.findByText("Narrow and short forms");
    resize(800, 340);
    resize(1000, 800);
    expect(form()).toBeNull();
    expect(screen.getByTestId("story-page")).toBe(pageNode);
  });

  it("with no size provider renders as on main", () => {
    render(<StoryTileBody tileKey="story-page:DEMO-63" context={context} place={place} />);
    expect(form()).toBeNull();
    expect(screen.getByTestId("story-page").closest("[hidden]")).toBeNull();
  });
});
