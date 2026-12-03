// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import { LEFT_NAV_VIEWS, readNavViews, useLeftNavViewStore } from "./left-nav-view";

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
