// SPDX-License-Identifier: MIT
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  LEFT_NAV_VIEWS,
  filesOpenNow,
  setFilesOpen,
  leftNavViewNow,
  navViewsOf,
  showFileInNav,
  showNavViewOrCollapse,
  useLeftNavViewStore,
  useNavShowsAgents,
} from "./left-nav-view";

describe("LEFT_NAV_VIEWS", () => {
  it("shows Context first, then Agents, then Workspaces", () => {
    expect(LEFT_NAV_VIEWS.map((v) => v.id)).toEqual(["context", "agents", "workspaces"]);
    expect(LEFT_NAV_VIEWS.map((v) => v.label)).toEqual(["Context", "Agents", "Workspaces"]);
  });
});

describe("useLeftNavViewStore", () => {
  it("keeps the choice per profile", () => {
    const { setView } = useLeftNavViewStore.getState();
    setView("p1", "agents");
    setView("p2", "workspaces");
    expect(useLeftNavViewStore.getState().byProfile).toMatchObject({
      p1: "agents",
      p2: "workspaces",
    });
  });

  it("lands on Workspaces at launch, whatever an older build saved", async () => {
    localStorage.setItem("codesense.left-nav-view", JSON.stringify({ "": "context" }));
    vi.resetModules();
    const fresh = await import("./left-nav-view");
    expect(fresh.leftNavViewNow()).toBe("workspaces");
    localStorage.removeItem("codesense.left-nav-view");
  });
});

describe("showNavViewOrCollapse", () => {
  const TEAM = "org:team";
  const navCollapsed = () => useViewerStore.getState().navCollapsed[TEAM] ?? false;
  const shown = () => useLeftNavViewStore.getState().byProfile[""];

  beforeEach(() => {
    useViewerStore.setState({ navCollapsed: {} });
    useLeftNavViewStore.setState({ byProfile: {} });
  });

  it("opens a collapsed nav on the tab", () => {
    useViewerStore.getState().setNavCollapsed(TEAM, true);
    showNavViewOrCollapse(TEAM, "agents");
    expect(navCollapsed()).toBe(false);
    expect(shown()).toBe("agents");
  });

  it("switches an open nav to another tab without collapsing it", () => {
    showNavViewOrCollapse(TEAM, "context");
    expect(navCollapsed()).toBe(false);
    expect(shown()).toBe("context");
  });

  it("collapses an open nav that already shows the tab", () => {
    showNavViewOrCollapse(TEAM, "agents");
    showNavViewOrCollapse(TEAM, "agents");
    expect(navCollapsed()).toBe(true);
    expect(shown()).toBe("agents");
  });

  it("collapses on Workspaces, the default tab, with nothing chosen yet", () => {
    showNavViewOrCollapse(TEAM, "workspaces");
    expect(navCollapsed()).toBe(true);
  });
});

describe("with the Context tab hidden (Settings)", () => {
  const TEAM = "org:team";
  const navCollapsed = () => useViewerStore.getState().navCollapsed[TEAM] ?? false;
  const hide = (hidden: boolean) =>
    useViewerStore.setState((s) => ({ settings: { ...s.settings, contextTab: !hidden } }));
  const reveal = vi.fn(() => true);

  beforeEach(() => {
    useViewerStore.setState({ navCollapsed: {}, revealInNav: reveal });
    useLeftNavViewStore.setState({ byProfile: {} });
    setFilesOpen(false);
    reveal.mockClear();
    hide(true);
  });

  it("offers Agents and Workspaces only; shown, every view, which is the default", () => {
    expect(navViewsOf(false).map((v) => v.id)).toEqual(["agents", "workspaces"]);
    expect(navViewsOf(true)).toBe(LEFT_NAV_VIEWS);
  });

  it("shows Workspaces for a Context choice", () => {
    useLeftNavViewStore.getState().setView("", "context");
    expect(leftNavViewNow()).toBe("workspaces");
    hide(false);
    expect(leftNavViewNow()).toBe("context");
  });

  it("the Context key opens the workspace view's Files section, and again collapses the nav", () => {
    useViewerStore.getState().setNavCollapsed(TEAM, true);
    showNavViewOrCollapse(TEAM, "context");
    expect(navCollapsed()).toBe(false);
    expect(leftNavViewNow()).toBe("workspaces");
    expect(filesOpenNow()).toBe(true);
    showNavViewOrCollapse(TEAM, "context");
    expect(navCollapsed()).toBe(true);
  });

  it("the Context key on Workspaces with Files folded unfolds Files, never collapses", () => {
    useLeftNavViewStore.getState().setView("", "workspaces");
    showNavViewOrCollapse(TEAM, "context");
    expect(navCollapsed()).toBe(false);
    expect(filesOpenNow()).toBe(true);
  });

  it("a shown file is put on screen in Files; with the tab shown, the view stays as it is", () => {
    useLeftNavViewStore.getState().setView("", "agents");
    expect(showFileInNav(TEAM, "docs/a.md")).toBe(true);
    expect(reveal).toHaveBeenCalledWith(TEAM, "docs/a.md", { expand: true });
    expect(leftNavViewNow()).toBe("workspaces");
    expect(filesOpenNow()).toBe(true);

    hide(false);
    useLeftNavViewStore.setState({ byProfile: { "": "agents" } });
    setFilesOpen(false);
    showFileInNav(TEAM, "docs/a.md");
    expect(leftNavViewNow()).toBe("agents");
    expect(filesOpenNow()).toBe(false);
  });
});

describe("useNavShowsAgents: the dock steps aside while the nav shows the agents", () => {
  const TEAM = "org:team";
  beforeEach(() => {
    useViewerStore.setState({ navCollapsed: {} });
    useLeftNavViewStore.setState({ byProfile: {} });
  });

  it("is true for an open nav on Agents, and false on another view or folded", async () => {
    useLeftNavViewStore.setState({ byProfile: { "": "agents" } });
    const hook = renderHook(() => useNavShowsAgents(TEAM));
    await waitFor(() => expect(hook.result.current).toBe(true));
    expect(leftNavViewNow()).toBe("agents");

    useViewerStore.getState().setNavCollapsed(TEAM, true);
    hook.rerender();
    expect(hook.result.current).toBe(false);

    useViewerStore.getState().setNavCollapsed(TEAM, false);
    useLeftNavViewStore.setState({ byProfile: { "": "workspaces" } });
    hook.rerender();
    expect(hook.result.current).toBe(false);
  });
});

describe("the workspace view's Files section", () => {
  it("starts unfolded, then keeps the person's own fold in the saved fold state", () => {
    useViewerStore.setState({ agentsPaneFolds: {} });
    expect(filesOpenNow()).toBe(true);
    setFilesOpen(false);
    expect(filesOpenNow()).toBe(false);
    expect(Object.values(useViewerStore.getState().agentsPaneFolds)).toEqual([true]);
    setFilesOpen(true);
    expect(useViewerStore.getState().agentsPaneFolds).toEqual({});
  });
});
