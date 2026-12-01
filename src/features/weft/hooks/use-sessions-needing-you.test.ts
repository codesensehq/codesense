// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useManagedSessionStore } from "@/shared/stores/use-managed-session-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { USER_HIDDEN_TAG } from "@/shared/lib/terminal-layout-projection";
import { installTerminalLayoutHarness, seedTerminalTabs } from "@/test/terminal-layout-harness";
import { useSessionsNeedingYou, waitingReason, workspaceLabel } from "./use-sessions-needing-you";
import type { Workspace } from "@/shared/stores/viewer-store";

installTerminalLayoutHarness();

const TEAM = "acme:core";
const tab = (id: string) => ({ session: id, name: `tab ${id}` });

beforeEach(() => {
  useAgentStateStore.setState({ bySession: {}, exitBySession: {}, stateSince: {}, seenAt: {} });
  useManagedSessionStore.setState({ pendingAsks: {} });
  useViewerStore.setState({
    aiStatusBySession: { blocked: "needs-permission" },
    workspaces: {
      [TEAM]: [{ id: "w1", kind: "story", cwd: "/w1", status: "ready", storyId: "ST-1" }],
    },
    softClosedWorkspaces: {},
  });
  seedTerminalTabs(TEAM, "w1", [
    tab("blocked"),
    tab("claude"),
    { ...tab("hidden"), placement: "background", tags: { [USER_HIDDEN_TAG]: "tab" } },
  ]);
});

describe("Weft's needs-you list reads the one definition", () => {
  it("names the current waiting kind, regardless of a retained progress note", () => {
    expect(waitingReason("permission", { phase: "blocked", note: "old block" })).toBe(
      "Needs approval",
    );
    expect(waitingReason("blocked", { phase: "blocked", note: "disk full" })).toBe(
      "Blocked: disk full",
    );
    expect(waitingReason("blocked", { phase: "dev", note: "old work" })).toBe("Blocked");
    expect(waitingReason("attention", undefined)).toBe("Needs you");
    expect(waitingReason("startup", undefined)).toBe("Waiting on a startup screen");
  });
  it("includes a crash and a Hidden tab's question, labelled, and drops them when resolved", () => {
    const { result } = renderHook(() => useSessionsNeedingYou(TEAM));
    expect(result.current.map((s) => [s.sessionId, s.kind, s.label, s.tabName])).toEqual([
      ["blocked", "permission", "ST-1", "tab blocked"],
    ]);

    act(() => {
      const agents = useAgentStateStore.getState();
      agents.recordSignal("claude", {
        tier: 1,
        signal: { kind: "claude-hook", event: "UserPromptSubmit" },
      });
      agents.recordCommandEnd("claude", 137);
      useManagedSessionStore.setState({
        pendingAsks: { q1: { correlationId: "q1", sessionId: "hidden", question: "Ship?" } },
      });
    });
    const rows = result.current.map((s) => [s.sessionId, s.kind, s.hidden]);
    expect(rows).toContainEqual(["claude", "crashed", false]);
    expect(rows).toContainEqual(["hidden", "question", true]);
    expect(rows).toHaveLength(3);

    act(() => useManagedSessionStore.setState({ pendingAsks: {} }));
    expect(result.current.map((s) => s.sessionId).sort()).toEqual(["blocked", "claude"]);
  });
});

describe("workspaceLabel never shows a raw workspace id", () => {
  const RAW = /cw_[0-9a-f]/;
  const ID = "cw_3f2a9c1e-0b1d-4c2e-9f00-1234567890ab";
  const context = (over: Partial<Workspace> = {}): Workspace => ({
    id: ID,
    kind: "context",
    cwd: "/home/me/code",
    status: "ready",
    ...over,
  });
  const story = (over: Partial<Workspace> = {}): Workspace => ({
    id: ID,
    kind: "story",
    cwd: "/home/me/code",
    status: "ready",
    ...over,
  });

  it.each<[string, Workspace | undefined, string]>([
    ["a named context workspace: its name", context({ contextWorktreeName: "notes" }), "notes"],
    ["an unnamed context workspace: Workspace", context(), "Workspace"],
    [
      "a context workspace named by its id: Workspace",
      context({ contextWorktreeName: ID }),
      "Workspace",
    ],
    ["a workspace no longer open: Workspace", undefined, "Workspace"],
    ["a story workspace: its story id", story({ storyId: "DEMO-63" }), "DEMO-63"],
    ["a story workspace with only a title: its title", story({ storyTitle: "Fix it" }), "Fix it"],
    ["a story workspace with a cw_ id and no story name: Workspace", story(), "Workspace"],
  ])("%s", (_label, ws, expected) => {
    expect(workspaceLabel(ws)).toBe(expected);
    expect(workspaceLabel(ws)).not.toMatch(RAW);
  });
});
