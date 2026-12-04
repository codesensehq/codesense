// SPDX-License-Identifier: MIT
/**
 * The mock's saved named workspaces round-trip as the backend's file does: a put replaces a record
 * by its id, a delete of an id it doesn't hold is fine, and the Foreman workspace's record is
 * never deleted.
 */
import { describe, expect, it } from "vitest";

import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";
import type { SavedNamedWorkspace } from "@/shared/stores/named-workspaces";

import { namedWorkspaceHandlers } from "./named-workspaces";

const record = (id: string, name: string): SavedNamedWorkspace => ({
  id,
  name,
  createdAtMs: 1,
  savedAtMs: 1,
  lastOpenedAtMs: 1,
  createdBy: "person",
  agents: [],
});

function store() {
  const handlers = namedWorkspaceHandlers("");
  const call = (cmd: string, args: Record<string, unknown> = {}) => handlers[cmd]!(args);
  return { handlers, list: () => call("named_workspaces_list") as SavedNamedWorkspace[], call };
}

describe("the mock's saved named workspaces", () => {
  it("put replaces a record by its id", () => {
    const s = store();
    s.call("named_workspaces_put", { record: record("ws:a", "A") });
    s.call("named_workspaces_put", { record: record("ws:b", "B") });
    s.call("named_workspaces_put", { record: record("ws:a", "A again") });
    expect(s.list().map((r) => [r.id, r.name])).toEqual([
      ["ws:a", "A again"],
      ["ws:b", "B"],
    ]);
  });

  it("delete removes a record, and deleting an id it doesn't hold is fine", () => {
    const s = store();
    s.call("named_workspaces_put", { record: record("ws:a", "A") });
    s.call("named_workspaces_delete", { id: "ws:a" });
    expect(() => s.call("named_workspaces_delete", { id: "ws:none" })).not.toThrow();
    expect(s.list()).toEqual([]);
  });

  it("never deletes the Foreman workspace's record", () => {
    const s = store();
    s.call("named_workspaces_put", { record: record(FOREMAN_WORKSPACE_ID, "Foreman") });
    expect(() => s.call("named_workspaces_delete", { id: FOREMAN_WORKSPACE_ID })).toThrow();
    expect(s.list().map((r) => r.id)).toEqual([FOREMAN_WORKSPACE_ID]);
  });
});
