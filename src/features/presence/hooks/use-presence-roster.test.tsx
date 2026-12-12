// SPDX-License-Identifier: MIT
/**
 * The roster hook over the live stores: an agent that acted in an app page's frame is located at
 * the workspace whose tile holds that page, through the frame registry and the team's tile cells;
 * its group is the one its session row carries; it is keyed by its role; and a click with
 * presence on goes to that tile.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentTreeNode } from "@/features/viewer/lib/agent-list-view";
import type { AgentSessionRow } from "@/tauri/commands";

const trees = vi.hoisted(() => ({ value: new Map<string, AgentTreeNode[]>() }));
vi.mock("@/features/viewer/lib/agent-list-projection", () => ({
  useAgentListTrees: () => trees.value,
  projectedSession: () => undefined,
}));
const calls = vi.hoisted(() => ({ list: [] as string[] }));
vi.mock("@/features/viewer/lib/focus-cascade", () => ({
  activateAndFocusTrayWorkspace: (team: string, ws: string) => calls.list.push(`ws:${team}/${ws}`),
}));
vi.mock("@/features/viewer/lib/tile-key-actions", () => ({
  focusTileCell: (scope: string, cell: string) => calls.list.push(`tile:${scope}/${cell}`),
}));

import { registerFrame } from "@/features/dashboard/lib/frame-lifecycle";
import { useTileCellTabs } from "@/shared/stores/tile-cell-tabs";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { usePresenceLanding } from "../lib/presence-go-to";
import { usePresenceStore } from "../lib/presence-store";
import { usePresenceRoster } from "./use-presence-roster";

const TEAM = "acme:default";
const row = {
  handle: "acme/default#ada",
  sessionId: "tab-ada",
  kind: "interactive",
  alive: true,
  displayName: "Ada",
  effectiveStatus: "running",
  launcher: null,
  startedWith: null,
  workGroup: "launch",
  startedAtMs: 1,
} as unknown as AgentSessionRow;

let unregister = () => {};

beforeEach(() => {
  calls.list = [];
  trees.value = new Map([[TEAM, [{ row, story: null, workspace: null, children: [] }]]]);
  useViewerStore.setState((s) => ({
    workspaces: { ...s.workspaces, [TEAM]: [{ id: "ws-launch", kind: "folder" }] } as never,
  }));
  useTileCellTabs.setState({ byTeam: {} });
  useTileCellTabs
    .getState()
    .update(TEAM, () => new Map([["ws-launch", { keys: ["app:mail"], active: "app:mail" }]]));
  unregister = registerFrame({
    frameId: "frame-7",
    dashboard: "apps/mail/tiles/inbox.html",
    panelId: "app:mail",
    teamKey: TEAM,
    post: () => {},
    hide: () => {},
  });
  usePresenceStore.setState({ bySession: {} });
  usePresenceLanding.setState({ session: null, at: 0 });
});

afterEach(() => unregister());

describe("usePresenceRoster", () => {
  it("locates an agent at the workspace of the app tile it acted in, in the group it set", () => {
    act(() =>
      usePresenceStore.getState().apply({
        kind: "view-action",
        phase: "finished",
        tile: "frame-7",
        app: "mail",
        what: "open",
        by: { agent: "Ada", session: "tab-ada" },
        at: 1,
      }),
    );
    const { result } = renderHook(() => usePresenceRoster());
    const [group] = result.current.roster.groups;
    expect(group!.workGroup).toBe("launch");
    expect(group!.leads[0]!.role.key).toBe("acme/default#ada");
    expect(group!.leads[0]!.currentSession).toBe("tab-ada");
    expect(group!.leads[0]!.location).toEqual({
      teamKey: TEAM,
      workspaceId: "ws-launch",
      tileKey: "app:mail",
      scopeId: TEAM,
      cell: "ws-launch",
      source: "action",
    });
    // No agent has presence on yet: it is in the quiet count.
    expect(result.current.roster.quiet.count).toBe(1);
  });

  it("with presence on, a click goes to that tile and asks to land on the agent", () => {
    act(() =>
      usePresenceStore.getState().apply({
        kind: "view-action",
        phase: "finished",
        tile: "frame-7",
        what: "open",
        by: { agent: "Ada", session: "tab-ada" },
        at: 1,
      }),
    );
    const on = (role: string) => role === "acme/default#ada";
    const { result } = renderHook(() => usePresenceRoster(on));
    const [entry] = result.current.roster.presence;
    act(() => result.current.goTo(entry!));
    expect(calls.list).toEqual([`ws:${TEAM}/ws-launch`, `tile:${TEAM}/ws-launch`]);
    expect(usePresenceLanding.getState().session).toBe("tab-ada");
  });
});
