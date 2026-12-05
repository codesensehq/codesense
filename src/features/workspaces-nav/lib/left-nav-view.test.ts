// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import { useViewerStore } from "@/shared/stores/viewer-store";

import {
  LEFT_NAV_VIEWS,
  readNavViews,
  showNavViewOrCollapse,
  useLeftNavViewStore,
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
    showNavViewOrCollapse(TEAM, "workspaces");
    expect(navCollapsed()).toBe(false);
    expect(shown()).toBe("workspaces");
  });

  it("collapses an open nav that already shows the tab", () => {
    showNavViewOrCollapse(TEAM, "agents");
    showNavViewOrCollapse(TEAM, "agents");
    expect(navCollapsed()).toBe(true);
    expect(shown()).toBe("agents");
  });

  it("collapses on Context, the default tab, with nothing chosen yet", () => {
    showNavViewOrCollapse(TEAM, "context");
    expect(navCollapsed()).toBe(true);
  });
});
