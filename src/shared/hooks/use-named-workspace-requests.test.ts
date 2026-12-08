// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/tauri/commands", () => ({ resolveNamedWorkspaceRequest: vi.fn() }));

import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import {
  createNamedWorkspace,
  ensureForemanWorkspace,
  FOREMAN_WORKSPACE_STAYS,
  namedWorkspaceById,
  openNamedWorkspace,
  resetNamedWorkspacesForTests,
  setDiscardedAgentsStopper,
  setNamedWorkspaceAgents,
  type NamedWorkspaceAgent,
} from "@/shared/stores/named-workspaces";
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
    setDiscardedAgentsStopper((agents) => stopped.push(agents));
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

  it("a close keeps the workspace and asks nothing", async () => {
    const id = createNamedWorkspace({ name: "Keep", createdBy: "person" });
    expect(await handleNamedWorkspaceRequest("close", { id })).toEqual({ id, status: "closed" });
    expect(namedWorkspaceById(id)).toMatchObject({ open: false });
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
  it("sends the reply, or the error, back under the request id", async () => {
    const reply = vi.fn().mockResolvedValue(undefined);
    const id = createNamedWorkspace({ name: "Saved", createdBy: "person" });
    await answerNamedWorkspaceRequest({ requestId: "r1", op: "list" }, reply);
    expect(reply).toHaveBeenCalledWith("r1", [expect.objectContaining({ id })], null);
    await answerNamedWorkspaceRequest({ requestId: "r2", op: "close", args: { id: "x" } }, reply);
    expect(reply).toHaveBeenLastCalledWith("r2", null, "No workspace x");
  });
});
