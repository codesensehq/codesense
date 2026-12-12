// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({
  resolveNamedWorkspaceRequest: vi.fn(),
  holdNamedWorkspaceRequest: vi.fn(),
}));

import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import {
  createNamedWorkspace,
  ensureForemanWorkspace,
  FOREMAN_WORKSPACE_STAYS,
  namedWorkspaceById,
  openNamedWorkspace,
  resetNamedWorkspacesForTests,
  setDeletedAgentsStopper,
  setNamedWorkspaceAgents,
  type NamedWorkspaceAgent,
} from "@/shared/stores/named-workspaces";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { AgentSessionRow } from "@/tauri/commands";
import {
  answerNamedWorkspaceRequest,
  handleNamedWorkspaceRequest,
} from "./use-named-workspace-requests";

let t = 1000;
beforeEach(() => {
  t = 1000;
  resetNamedWorkspacesForTests(() => (t += 10));
});
afterEach(() => resetNamedWorkspacesForTests());

describe("handleNamedWorkspaceRequest", () => {
  it("ensure makes an agent's workspace once and reuses it by name", async () => {
    const made = (await handleNamedWorkspaceRequest("ensure", {
      name: "Research",
      createdBySession: "lead#dev",
    })) as { id: string; created: boolean; createdBySession?: string };
    expect(made).toMatchObject({ id: "ws:research", created: true, createdBySession: "lead#dev" });
    const again = (await handleNamedWorkspaceRequest("ensure", { name: "research" })) as {
      id: string;
      created: boolean;
    };
    expect(again).toMatchObject({ id: "ws:research", created: false });
  });

  it("ensure with no session is the person's", async () => {
    await handleNamedWorkspaceRequest("ensure", { name: "Mine", cwd: "/ctx/content" });
    expect(namedWorkspaceById("ws:mine")).toMatchObject({
      createdBy: "person",
      cwd: "/ctx/content",
    });
  });

  it("addAgent records a launched agent so a delete stops it", async () => {
    const id = createNamedWorkspace({ name: "Scratch", createdBy: { agentSession: "me" } });
    await handleNamedWorkspaceRequest("addAgent", {
      id,
      agentKey: "builtin/claude",
      cwd: "/ctx/content",
      sessionId: "s-1",
      handle: "_worker/o/t/ws-scratch",
    });
    expect(namedWorkspaceById(id)?.agents).toEqual([
      {
        agentKey: "builtin/claude",
        cwd: "/ctx/content",
        sessionId: "s-1",
        handle: "_worker/o/t/ws-scratch",
        launchedHere: true,
      },
    ]);
    const stopped: NamedWorkspaceAgent[][] = [];
    setDeletedAgentsStopper((agents) => stopped.push(agents));
    const closed = await handleNamedWorkspaceRequest("delete", { id });
    expect(closed).toEqual({ id, status: "deleted" });
    expect(namedWorkspaceById(id)).toBeUndefined();
    expect(stopped[0]?.map((a) => a.sessionId)).toEqual(["s-1"]);
  });

  it("addAgent names a tab already recorded from the workspace's tabs, keeping one record", async () => {
    const id = createNamedWorkspace({ name: "Scratch", createdBy: "person" });
    setNamedWorkspaceAgents(id, [
      { agentKey: "claude", cwd: "/ctx/wt", name: "Pip", sessionId: "s-1", launchedHere: true },
    ]);
    await handleNamedWorkspaceRequest("addAgent", {
      id,
      agentKey: "builtin/claude",
      cwd: "/ctx/wt",
      sessionId: "s-1",
      handle: "_worker/o/t/pip",
    });
    expect(namedWorkspaceById(id)?.agents).toEqual([
      {
        agentKey: "builtin/claude",
        cwd: "/ctx/wt",
        name: "Pip",
        sessionId: "s-1",
        handle: "_worker/o/t/pip",
        launchedHere: true,
      },
    ]);
  });

  it("list flattens the creator and counts what runs, for the delete rule", async () => {
    createNamedWorkspace({ name: "A", createdBy: { agentSession: "s-9" } });
    createNamedWorkspace({ name: "B", createdBy: "person" });
    const rows = (await handleNamedWorkspaceRequest("list", {})) as {
      name: string;
      createdBySession?: string;
      running: number;
    }[];
    expect(rows.map((r) => [r.name, r.createdBySession, r.running])).toEqual([
      ["B", undefined, 0],
      ["A", "s-9", 0],
    ]);
    expect(rows[0]).not.toHaveProperty("saved");
  });

  it("a close with nothing working closes at once, keeping the workspace listed", async () => {
    const id = createNamedWorkspace({ name: "Keep", createdBy: "person" });
    expect(await handleNamedWorkspaceRequest("close", { id })).toEqual({ id, status: "closed" });
    expect(namedWorkspaceById(id)).toMatchObject({ open: false });
  });

  describe("a close stops its agents, as the Workspaces list's Close does", () => {
    const seat = (status: "thinking" | "idle") => {
      const id = createNamedWorkspace({ name: "Build", createdBy: "person" });
      setNamedWorkspaceAgents(id, [
        { agentKey: "builtin/claude", cwd: "/w", sessionId: "s-1", launchedHere: true },
      ]);
      useAgentListProjectionStore.setState({
        sessions: [
          {
            id: "s-1",
            sessionId: "s-1",
            handle: "build#dev",
            displayName: "Dev",
            kind: "dashboard-launched",
            alive: true,
            backgrounded: false,
            startedWith: null,
            startedAtMs: null,
            launcher: null,
            lastOutputMs: null,
            effectiveStatus: status,
          } as AgentSessionRow,
        ],
      });
      const kill = vi
        .spyOn(useViewerStore.getState(), "removeTerminalTabBySession")
        .mockResolvedValue(undefined as never);
      return { id, kill };
    };
    afterEach(() => {
      useAgentListProjectionStore.setState({ sessions: [] });
      vi.restoreAllMocks();
    });

    it("asks first while an agent works: nothing closes or stops without confirm", async () => {
      const { id, kill } = seat("thinking");
      expect(await handleNamedWorkspaceRequest("close", { id })).toEqual({
        id,
        status: "confirmationNeeded",
        working: ["Dev"],
      });
      expect(namedWorkspaceById(id)).toMatchObject({ open: true });
      expect(kill).not.toHaveBeenCalled();
    });

    it("with confirm, closes it and stops the working agent", async () => {
      const { id, kill } = seat("thinking");
      expect(await handleNamedWorkspaceRequest("close", { id, confirm: true })).toEqual({
        id,
        status: "closed",
      });
      expect(namedWorkspaceById(id)).toMatchObject({ open: false });
      expect(kill).toHaveBeenCalledWith("s-1", { kill: true });
    });

    it("stops an idle agent without asking", async () => {
      const { id, kill } = seat("idle");
      expect(await handleNamedWorkspaceRequest("close", { id })).toEqual({ id, status: "closed" });
      expect(kill).toHaveBeenCalledWith("s-1", { kill: true });
    });
  });

  it("there is no save op any more", async () => {
    const id = createNamedWorkspace({ name: "Keep", createdBy: "person" });
    await expect(handleNamedWorkspaceRequest("save", { id })).rejects.toThrow("Unknown");
  });

  it("a close or delete of the Foreman workspace is refused with the reason", async () => {
    await ensureForemanWorkspace({ agentKey: "docs/team/foreman", cwd: "/docs" });
    openNamedWorkspace(FOREMAN_WORKSPACE_ID);
    for (const op of ["close", "delete"]) {
      await expect(handleNamedWorkspaceRequest(op, { id: FOREMAN_WORKSPACE_ID })).rejects.toThrow(
        FOREMAN_WORKSPACE_STAYS,
      );
    }
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({ open: true });
    const reply = vi.fn().mockResolvedValue(undefined);
    await answerNamedWorkspaceRequest(
      { requestId: "r9", op: "close", args: { id: FOREMAN_WORKSPACE_ID } },
      reply,
    );
    expect(reply).toHaveBeenCalledWith("r9", null, FOREMAN_WORKSPACE_STAYS);
  });

  it("an unknown workspace or op is an error the tool reports", async () => {
    await expect(handleNamedWorkspaceRequest("close", { id: "ws:nope" })).rejects.toThrow(
      "No workspace ws:nope",
    );
    await expect(handleNamedWorkspaceRequest("explode", {})).rejects.toThrow("Unknown");
  });
});

describe("answerNamedWorkspaceRequest", () => {
  it("holds every request before it runs, so a close or an export waits for the person", async () => {
    const reply = vi.fn().mockResolvedValue(undefined);
    const hold = vi.fn().mockResolvedValue(undefined);
    await answerNamedWorkspaceRequest({ requestId: "r7", op: "tile.close", args: {} }, reply, hold);
    expect(hold).toHaveBeenCalledWith("r7");
    expect(hold.mock.invocationCallOrder[0]).toBeLessThan(reply.mock.invocationCallOrder[0]);
    await answerNamedWorkspaceRequest(
      { requestId: "r8", op: "file.export", args: {} },
      reply,
      hold,
    );
    expect(hold).toHaveBeenLastCalledWith("r8");
    // Rust decides which ops may wait past the limit; the window holds them all.
    await answerNamedWorkspaceRequest({ requestId: "r9", op: "list" }, reply, hold);
    expect(hold).toHaveBeenLastCalledWith("r9");
  });

  it("sends the reply, or the error, back under the request id", async () => {
    const reply = vi.fn().mockResolvedValue(undefined);
    const id = createNamedWorkspace({ name: "Saved", createdBy: "person" });
    await answerNamedWorkspaceRequest({ requestId: "r1", op: "list" }, reply);
    expect(reply).toHaveBeenCalledWith("r1", [expect.objectContaining({ id })], null);
    await answerNamedWorkspaceRequest({ requestId: "r2", op: "close", args: { id: "x" } }, reply);
    expect(reply).toHaveBeenLastCalledWith("r2", null, "No workspace x");
  });
});
