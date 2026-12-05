// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mounts = vi.hoisted(() => ({ agents: 0, workspaces: 0, context: 0 }));

vi.mock("./nav-agents-section", () => ({
  NavAgentsSection: () => {
    useEffect(() => void mounts.agents++, []);
    return <p>agents</p>;
  },
}));
vi.mock("./workspaces-list", () => ({
  WorkspacesList: () => {
    useEffect(() => void mounts.workspaces++, []);
    return <p>workspaces</p>;
  },
}));
vi.mock("./left-nav-toggle", () => ({ LeftNavToggle: () => null }));
const docs = vi.hoisted(() => ({ open: vi.fn(() => true) }));
vi.mock("@/features/org/lib/codesense-docs-landing", () => ({ openCodesenseDocs: docs.open }));

import type { LeftNavView } from "../lib/left-nav-view";
import { LeftNavViews } from "./left-nav-views";

function Context() {
  useEffect(() => void mounts.context++, []);
  return <p>context</p>;
}

const pane = (id: LeftNavView) => document.querySelector<HTMLElement>(`[data-nav-pane="${id}"]`);

describe("LeftNavViews", () => {
  beforeEach(() => Object.assign(mounts, { agents: 0, workspaces: 0, context: 0 }));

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

  it("ends with a Docs row that opens the docs, and none with the tiles off", () => {
    const at = (on: boolean) => (
      <LeftNavViews on={on} teamKey="org:team" view="context" onChange={() => {}}>
        <Context />
      </LeftNavViews>
    );
    const { rerender } = render(at(false));
    expect(screen.queryByRole("button", { name: "Docs" })).toBeNull();
    rerender(at(true));
    const row = screen.getByRole("button", { name: "Docs" });
    expect(row.closest("[data-nav-pane]")).toBeNull();
    fireEvent.click(row);
    expect(docs.open).toHaveBeenCalledTimes(1);
  });
});
