// SPDX-License-Identifier: MIT
/**
 * The Foreman workspace stays open: no Hide, End, Close or Delete reaches it, from a menu, a key,
 * an agent's request or an internal teardown, while any other named workspace still closes. Nor
 * is it duplicated.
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
import { closeWorkspace, endWorkspace, hideWorkspace } from "./terminal-close";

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

describe("the Foreman workspace stays open", () => {
  it("through the viewer's close, even an internal teardown's", () => {
    s().closeWorkspace(TEAM, FOREMAN_WORKSPACE_ID);
    s().closeWorkspace(TEAM, FOREMAN_WORKSPACE_ID, { killTerminals: true, bypassRootGuard: true });
    s().requestCloseWorkspace(TEAM, FOREMAN_WORKSPACE_ID);
    expect(ids()).toContain(FOREMAN_WORKSPACE_ID);
    expect(s().softClosedWorkspaces[TEAM]?.[FOREMAN_WORKSPACE_ID]).toBeUndefined();
  });

  it("through Hide, End and the strip's ×", async () => {
    hideWorkspace(TEAM, FOREMAN_WORKSPACE_ID);
    expect(await endWorkspace(TEAM, FOREMAN_WORKSPACE_ID, new Map())).toBe(false);
    await closeWorkspace(TEAM, FOREMAN_WORKSPACE_ID);
    expect(ids()).toContain(FOREMAN_WORKSPACE_ID);
  });

  it("through a named workspace's Close and Delete", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ requestCloseWorkspace: hide });
    await closeNamedWorkspaceTile(TEAM, FOREMAN_WORKSPACE_ID, { discard: true });
    await deleteNamedWorkspaceTile(TEAM, FOREMAN_WORKSPACE_ID);
    expect(hide).not.toHaveBeenCalled();
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({ saved: true, open: true });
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
