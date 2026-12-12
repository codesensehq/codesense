// SPDX-License-Identifier: MIT
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mounts = vi.hoisted(() => ({ agents: 0, workspaces: 0, context: 0 }));

vi.mock("./nav-agents-section", () => ({
  NavAgentsSection: () => {
    useEffect(() => void mounts.agents++, []);
    return <p>agents</p>;
  },
}));
vi.mock("./workspaces-tree", () => ({
  WorkspacesTree: () => {
    useEffect(() => void mounts.workspaces++, []);
    return <p>workspaces</p>;
  },
}));
vi.mock("./workspaces-list", () => ({ CurrentWorkspaceTiles: () => <p>tiles</p> }));
vi.mock("./left-nav-toggle", () => ({ LeftNavToggle: () => null }));
const docs = vi.hoisted(() => ({ open: vi.fn(() => true) }));
vi.mock("@/features/org/lib/codesense-docs-landing", () => ({ openCodesenseDocs: docs.open }));

import type { LeftNavView } from "../lib/left-nav-view";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { LeftNavViews } from "./left-nav-views";

function Context() {
  useEffect(() => void mounts.context++, []);
  return <p>context</p>;
}

const pane = (id: LeftNavView) => document.querySelector<HTMLElement>(`[data-nav-pane="${id}"]`);

describe("LeftNavViews", () => {
  beforeEach(() => {
    Object.assign(mounts, { agents: 0, workspaces: 0, context: 0 });
    useViewerStore.setState({ agentsPaneFolds: {} });
  });

  it("keeps every shown view mounted and hides the others, so a switch never remounts", () => {
    const at = (view: LeftNavView) => (
      <LeftNavViews on teamKey="org:team" view={view} onChange={() => {}}>
        <Context />
      </LeftNavViews>
    );
    const { rerender } = render(at("context"));
    expect(pane("agents")).toBeNull();
    expect(screen.getByText("context")).toBeTruthy();

    for (const view of ["agents", "workspaces", "context", "agents", "workspaces"] as const) {
      act(() => rerender(at(view)));
      for (const id of ["agents", "context", "workspaces"] as const)
        expect(pane(id)?.hidden ?? true).toBe(id !== view);
    }
    expect(mounts).toEqual({ agents: 1, workspaces: 1, context: 1 });
  });

  it("moves the file list into the Files section while it is unfolded, never mounting it again", () => {
    render(
      <LeftNavViews on teamKey="org:team" view="workspaces" onChange={() => {}}>
        <Context />
      </LeftNavViews>,
    );
    const files = screen.getByRole("button", { name: "Files" });
    expect(files.getAttribute("aria-expanded")).toBe("true");
    expect(pane("workspaces")?.contains(screen.getByText("context"))).toBe(true);

    act(() => files.click());
    expect(pane("context")?.contains(screen.getByText("context"))).toBe(true);
    act(() => files.click());
    expect(pane("workspaces")?.contains(screen.getByText("context"))).toBe(true);
    expect(mounts.context).toBe(1);
  });

  it("lands with Files and Workspaces unfolded and Open folded, then keeps the Files fold", () => {
    render(
      <LeftNavViews on teamKey="org:team" view="workspaces" onChange={() => {}}>
        <Context />
      </LeftNavViews>,
    );
    const folded = (name: string) =>
      screen.getByRole("button", { name }).getAttribute("aria-expanded");
    expect([folded("Open"), folded("Files"), folded("Workspaces")]).toEqual([
      "false",
      "true",
      "true",
    ]);
    expect(screen.getByText("workspaces")).toBeTruthy();
    // Folded by the person, it stays folded: the choice is in the saved fold state.
    act(() => screen.getByRole("button", { name: "Files" }).click());
    cleanup();
    render(
      <LeftNavViews on teamKey="org:team" view="workspaces" onChange={() => {}}>
        <Context />
      </LeftNavViews>,
    );
    expect(folded("Files")).toBe("false");
  });

  it("has no Docs row: the docs are an app, opened from a + menu or Help", () => {
    const at = (on: boolean) => (
      <LeftNavViews on={on} teamKey="org:team" view="context" onChange={() => {}}>
        <Context />
      </LeftNavViews>
    );
    const { rerender } = render(at(false));
    expect(screen.queryByRole("button", { name: "Docs" })).toBeNull();
    rerender(at(true));
    expect(screen.queryByRole("button", { name: "Docs" })).toBeNull();
    expect(docs.open).not.toHaveBeenCalled();
  });
});
