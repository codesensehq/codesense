// SPDX-License-Identifier: MIT
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  LEFT_NAV_VIEWS,
  readNavViews,
  leftNavViewNow,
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

describe("readNavViews", () => {
  it("keeps each profile's valid choice and drops the rest", () => {
    expect(readNavViews(JSON.stringify({ a: "agents", b: "bogus", c: "workspaces" }))).toEqual({
      a: "agents",
      c: "workspaces",
    });
  });

  it("reads nothing from missing or bad data", () => {
    expect(readNavViews(null)).toEqual({});
    expect(readNavViews("{")).toEqual({});
    expect(readNavViews("[]")).toEqual({});
  });
});

describe("useLeftNavViewStore", () => {
  it("keeps the choice per profile and writes it through", () => {
    const { setView } = useLeftNavViewStore.getState();
    setView("p1", "agents");
    setView("p2", "workspaces");
    expect(useLeftNavViewStore.getState().byProfile).toMatchObject({
      p1: "agents",
      p2: "workspaces",
    });
    expect(readNavViews(localStorage.getItem("codesense.left-nav-view"))).toMatchObject({
      p1: "agents",
      p2: "workspaces",
    });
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
