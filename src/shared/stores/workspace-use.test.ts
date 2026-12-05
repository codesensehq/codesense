// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from "vitest";

import {
  createNamedWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
} from "./named-workspaces";
import { markWorkspaceUsed, resetWorkspaceUseForTests, useWorkspaceUse } from "./workspace-use";

beforeEach(() => {
  resetNamedWorkspacesForTests(() => 500);
  resetWorkspaceUseForTests();
});

describe("markWorkspaceUsed", () => {
  it("stamps a named workspace's record", () => {
    const id = createNamedWorkspace({ name: "A", createdBy: "person" });
    markWorkspaceUsed(id, { now: 900 });
    expect(namedWorkspaceById(id)!.lastUsedAtMs).toBeGreaterThan(0);
    expect(useWorkspaceUse.getState().usedAt[id]).toBeUndefined();
  });

  it("keeps a story workspace's stamp in memory", () => {
    markWorkspaceUsed("story-1", { now: 900 });
    expect(useWorkspaceUse.getState().usedAt["story-1"]).toBe(900);
  });

  it("drops a focus stamp that comes within its throttle", () => {
    markWorkspaceUsed("story-1", { now: 1000 });
    markWorkspaceUsed("story-1", { now: 20_000, throttleMs: 30_000 });
    expect(useWorkspaceUse.getState().usedAt["story-1"]).toBe(1000);
    markWorkspaceUsed("story-1", { now: 31_001, throttleMs: 30_000 });
    expect(useWorkspaceUse.getState().usedAt["story-1"]).toBe(31_001);
  });
});
