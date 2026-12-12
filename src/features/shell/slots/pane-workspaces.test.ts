// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  send: vi.fn((_key?: string, _area?: string) => true),
  unbind: vi.fn(),
  panel: vi.fn(),
  aside: vi.fn(async () => "acme:default" as string | null),
  bindings: {} as Record<string, string>,
  areas: [{ id: "right" }, { id: "bottom" }] as Array<{ id: string }>,
  listener: null as null | ((s: { bindings: Record<string, string> }) => void),
}));
vi.mock("./slot-areas", () => ({
  sendWorkspaceToArea: m.send,
  unbindArea: m.unbind,
  workspaceScopeOf: (team: string, id: string) => `${team}|${id}`,
  useSlotAreas: {
    getState: () => ({ bindings: m.bindings, areas: m.areas }),
    subscribe: (listener: (s: { bindings: Record<string, string> }) => void) => {
      m.listener = listener;
      return () => {};
    },
  },
}));
vi.mock("./slot-defaults", () => ({ whenAreaRegistered: async () => true }));
vi.mock("@/features/shell/lib/right-area", () => ({ RIGHT_AREA: "right" }));
const undo = vi.hoisted(() => ({
  record: vi.fn((_team: string, change: () => unknown, _by: unknown) => change()),
  bindings: null as null | {
    read: (team: string) => Record<string, string>;
    apply: (team: string, areas: Record<string, string>) => void;
  },
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  recordPaneChange: undo.record,
  setPaneBindings: (b: typeof undo.bindings) => (undo.bindings = b),
}));
vi.mock("@/shared/lib/team-key", () => ({ getActiveTeamKey: () => "acme:default" }));
vi.mock("@/features/viewer/lib/terminal-column", () => ({ BOTTOM_AREA: "bottom" }));
vi.mock("@/shared/stores/panel-behaviour", () => ({ setPanelVisible: m.panel }));
vi.mock("@/features/viewer/lib/named-workspaces-app", () => ({
  openSavedWorkspaceAside: m.aside,
  whenSavedWorkspacesReady: async () => true,
}));
vi.mock("@/shared/stores/named-workspaces", () => ({
  namedWorkspaceById: (id: string) => (id === "ws-leads" ? { id, name: "Leads" } : undefined),
  namedWorkspaceByName: (name: string) => (name === "Leads" ? { id: "ws-leads", name } : undefined),
}));
const viewer = vi.hoisted(() => ({
  layoutMode: "viewer" as string,
  lastTerminalMode: "shared",
  setLayoutMode: vi.fn(),
  setTerminalVisible: vi.fn(),
  workspaces: { "acme:default": [{ id: "ws-leads", kind: "generic" }] },
}));
vi.mock("@/shared/stores/viewer-store", () => ({ useViewerStore: { getState: () => viewer } }));
vi.mock("@/shared/lib/workspace-key", () => ({
  parseWorkspaceKey: (key: string) => ({ teamKey: key.split("|")[0], form: key.split("|")[1] }),
  workspaceKey: (team: string, w: { id: string }) => `${team}|${w.id}`,
}));

import { handlePaneRequest, restorePaneWorkspaces } from "./pane-workspaces";

describe("the pane tools in the window", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.bindings = {};
    m.areas = [{ id: "right" }, { id: "bottom" }];
    viewer.layoutMode = "viewer";
  });
  afterEach(() => localStorage.clear());

  it("shows a workspace, by id or name, in the right pane and opens it without focus", async () => {
    await expect(
      handlePaneRequest("pane.openWorkspace", { workspace: "Leads", pane: "right" }),
    ).resolves.toEqual({ workspace: "Leads", pane: "right" });
    expect(m.send).toHaveBeenCalledWith("acme:default|ws-leads", "right");
    expect(m.panel).toHaveBeenCalledWith("right", true);
  });

  it("opens the bottom pane back from the viewer-only layout", async () => {
    await handlePaneRequest("pane.openWorkspace", { workspace: "ws-leads", pane: "bottom" });
    expect(m.send).toHaveBeenCalledWith("acme:default|ws-leads", "bottom");
    expect(viewer.setLayoutMode).toHaveBeenCalledWith("shared");
  });

  it("refuses an unknown workspace or pane, changing nothing", async () => {
    await expect(
      handlePaneRequest("pane.openWorkspace", { workspace: "nope", pane: "right" }),
    ).rejects.toThrow(/No workspace nope/);
    expect(() => handlePaneRequest("pane.close", { pane: "left" })).toThrow(/right or bottom/);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("closes a pane: its workspace leaves it and it hides", () => {
    m.bindings = { right: "acme:default|ws-leads" };
    expect(handlePaneRequest("pane.close", { pane: "right" })).toEqual({
      pane: "right",
      closed: "Leads",
    });
    expect(m.unbind).toHaveBeenCalledWith("right");
    expect(m.panel).toHaveBeenCalledWith("right", false);
  });

  it("records each open as one undo step by the agent that asked", async () => {
    await handlePaneRequest("pane.openWorkspace", {
      workspace: "Leads",
      pane: "right",
      session: "s1",
    });
    expect(undo.record).toHaveBeenCalledWith("acme:default", expect.any(Function), {
      kind: "agent",
      id: "s1",
    });
  });

  it("puts each pane's workspace back on an undo, and reads them for the step", () => {
    m.bindings = { right: "acme:default|ws-leads", bottom: "other:team|x" };
    expect(undo.bindings?.read("acme:default")).toEqual({ right: "acme:default|ws-leads" });
    undo.bindings?.apply("acme:default", { bottom: "acme:default|ws-leads" });
    expect(m.send).toHaveBeenCalledWith("acme:default|ws-leads", "bottom");
    expect(m.unbind).toHaveBeenCalledWith("right");
  });

  it("an undo moves only the pane its step changed: the other stays shown or hidden", () => {
    // The step: an agent showed a workspace in the right pane, which was empty; bottom was empty
    // and shown, and stays so.
    m.bindings = { right: "acme:default|ws-leads" };
    undo.bindings?.apply("acme:default", {});
    expect(m.unbind).toHaveBeenCalledWith("right");
    expect(m.panel).toHaveBeenCalledWith("right", false);
    expect(viewer.setLayoutMode).not.toHaveBeenCalled();
    expect(viewer.setTerminalVisible).not.toHaveBeenCalled();
  });

  it("an undo skips a pane whose area isn't mounted, and still applies the rest", () => {
    // The bottom area's host is gone; showing a workspace there would throw.
    m.areas = [{ id: "right" }];
    m.send.mockImplementation((_key?: string, area?: string) => {
      if (area === "bottom") throw new Error("slot area bottom is not registered");
      return true;
    });
    m.bindings = { right: "acme:default|ws-leads" };
    expect(() =>
      undo.bindings?.apply("acme:default", { bottom: "acme:default|ws-leads" }),
    ).not.toThrow();
    expect(m.unbind).toHaveBeenCalledWith("right");
    m.send.mockImplementation(() => true);
  });

  it("an undo leaves a pane showing another team's workspace as it is", () => {
    m.bindings = { bottom: "other:team|x" };
    undo.bindings?.apply("acme:default", {});
    expect(m.unbind).not.toHaveBeenCalled();
    expect(viewer.setLayoutMode).not.toHaveBeenCalled();
  });

  it("puts back what each pane showed on the next start", async () => {
    // The bottom pane's workspace can't be put back this start (gone, or not ready yet).
    localStorage.setItem(
      "codesense.pane-workspaces",
      JSON.stringify({ right: "ws-leads", bottom: "ws-later" }),
    );
    await restorePaneWorkspaces();
    expect(m.send).toHaveBeenCalledWith("acme:default|ws-leads", "right");
    // A change to the right pane keeps the bottom's saved workspace for the next start.
    m.bindings = { right: "acme:default|ws-leads" };
    m.listener?.({ bindings: m.bindings });
    expect(JSON.parse(localStorage.getItem("codesense.pane-workspaces")!)).toEqual({
      right: "ws-leads",
      bottom: "ws-later",
    });
    // A start is no undo step, and leaves the pane shown or hidden as the person left it.
    expect(undo.record).not.toHaveBeenCalled();
    expect(m.panel).not.toHaveBeenCalled();
    expect(viewer.setLayoutMode).not.toHaveBeenCalled();
  });
});
