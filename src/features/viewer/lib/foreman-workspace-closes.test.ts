// SPDX-License-Identifier: MIT
/**
 * The Foreman workspace is the person's to organize: it closes, hides and ends like any workspace,
 * from a menu, a key or the strip's ×, and stays listed to open again. Only Delete refuses it (the
 * app needs its record), and it is never duplicated (a copy would run a second Foreman).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import { FOREMAN_AGENT_KEY, FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import {
  ensureForemanWorkspace,
  namedWorkspaceById,
  openNamedWorkspace,
  namedWorkspaceRows,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";

import {
  closeNamedWorkspaceTile,
  deleteNamedWorkspaceTile,
  duplicateNamedWorkspaceTile,
} from "./named-workspaces-app";
import { endWorkspace } from "./terminal-close";

const TEAM = "acme:default";
const named = (id: string): Workspace =>
  ({ id, kind: "named", cwd: "/docs", status: "ready" }) as Workspace;
const s = () => useViewerStore.getState();
const ids = () => (s().workspaces[TEAM] ?? []).map((w) => w.id);

const initial = useViewerStore.getState();
beforeEach(async () => {
  resetNamedWorkspacesForTests();
  await ensureForemanWorkspace({ agentKey: FOREMAN_AGENT_KEY, cwd: "/docs" });
  openNamedWorkspace(FOREMAN_WORKSPACE_ID);
  useViewerStore.setState({
    workspaces: { [TEAM]: [named(FOREMAN_WORKSPACE_ID), named("ws:other")] },
    activeWorkspace: { [TEAM]: FOREMAN_WORKSPACE_ID },
    softClosedWorkspaces: {},
  });
});
afterEach(() => {
  resetNamedWorkspacesForTests();
  useViewerStore.setState(initial, true);
});

describe("the Foreman workspace, like any workspace", () => {
  it("closes through the viewer's close", () => {
    s().closeWorkspace(TEAM, FOREMAN_WORKSPACE_ID);
    expect(ids()).not.toContain(FOREMAN_WORKSPACE_ID);
  });

  it("ends through End, as any workspace with nothing running", async () => {
    expect(await endWorkspace(TEAM, FOREMAN_WORKSPACE_ID, new Map())).toBe(true);
  });

  it("closes through a named workspace's Close, and stays listed to open again", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ requestCloseWorkspace: hide });
    await closeNamedWorkspaceTile(TEAM, FOREMAN_WORKSPACE_ID);
    expect(hide).toHaveBeenCalledWith(TEAM, FOREMAN_WORKSPACE_ID);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({ open: false });
  });

  it("is never deleted: the app needs its record", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ requestCloseWorkspace: hide });
    await deleteNamedWorkspaceTile(TEAM, FOREMAN_WORKSPACE_ID);
    expect(hide).not.toHaveBeenCalled();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toBeDefined();
  });

  it("is never duplicated: a copy would run a second Foreman", async () => {
    useViewerStore.setState({ openWorkspace: vi.fn() });
    await duplicateNamedWorkspaceTile(TEAM, FOREMAN_WORKSPACE_ID);
    expect(namedWorkspaceRows().map((r) => r.id)).toEqual([FOREMAN_WORKSPACE_ID]);
  });

  it("while another named workspace still closes", () => {
    s().closeWorkspace(TEAM, "ws:other");
    expect(ids()).not.toContain("ws:other");
  });
});
