// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeNamedWorkspace,
  createNamedWorkspace,
  deleteNamedWorkspace,
  duplicateNamedWorkspace,
  loadNamedWorkspaces,
  namedWorkspaceById,
  namedWorkspaceByName,
  namedWorkspaceNameTaken,
  namedWorkspaceRows,
  openNamedWorkspace,
  renameNamedWorkspace,
  resetNamedWorkspacesForTests,
  saveNamedWorkspace,
  setCloseUnsavedPrompt,
  setNamedWorkspaceAgents,
  setNamedWorkspacesPersistence,
  useNamedWorkspaces,
  type SavedNamedWorkspace,
} from "./named-workspaces";

let t = 1000;
beforeEach(() => {
  t = 1000;
  resetNamedWorkspacesForTests(() => (t += 10));
});
afterEach(() => resetNamedWorkspacesForTests());

const AGENT = { agentKey: "claude", cwd: "/repo", cliSessionId: "abc" };

describe("createNamedWorkspace", () => {
  it("makes an open, unsaved, dirty workspace with a default name and a slug id", () => {
    const id = createNamedWorkspace({ createdBy: "person" });
    expect(id).toBe("ws:untitled-1");
    expect(namedWorkspaceById(id)).toMatchObject({
      name: "Untitled 1",
      saved: false,
      open: true,
      dirty: true,
    });
    expect(createNamedWorkspace({ createdBy: "person" })).toBe("ws:untitled-2");
  });

  it("adds -2 to an id whose slug is taken", () => {
    expect(createNamedWorkspace({ name: "Bug hunt", createdBy: "person" })).toBe("ws:bug-hunt");
    expect(createNamedWorkspace({ name: "bug  hunt!", createdBy: "person" })).toBe("ws:bug-hunt-2");
  });
});

describe("save and close", () => {
  it("saves a workspace and reloads it closed from the backend", async () => {
    const id = createNamedWorkspace({ name: "Alpha", createdBy: "person" });
    setNamedWorkspaceAgents(id, [AGENT]);
    await saveNamedWorkspace(id);
    expect(namedWorkspaceById(id)).toMatchObject({ saved: true, dirty: false });
    expect(await closeNamedWorkspace(id, { interactive: true })).toBe("closed");
    expect(namedWorkspaceById(id)).toMatchObject({ saved: true, open: false });
    expect(openNamedWorkspace(id)).toEqual([AGENT]);
  });

  it("discards an unsaved workspace with no prompt when discard is set", async () => {
    let asked = false;
    setCloseUnsavedPrompt(async () => {
      asked = true;
      return "save";
    });
    const id = createNamedWorkspace({ createdBy: { agentSession: "s1" } });
    expect(await closeNamedWorkspace(id, { discard: true, interactive: true })).toBe("discarded");
    expect(asked).toBe(false);
    expect(namedWorkspaceById(id)).toBeUndefined();
  });

  it("asks Save / Discard / Cancel when closing an unsaved one interactively", async () => {
    const id = createNamedWorkspace({ name: "Beta", createdBy: "person" });
    setCloseUnsavedPrompt(async () => "cancel");
    expect(await closeNamedWorkspace(id, { interactive: true })).toBe("cancelled");
    expect(namedWorkspaceById(id)?.open).toBe(true);
    setCloseUnsavedPrompt(async () => "save");
    expect(await closeNamedWorkspace(id, { interactive: true })).toBe("saved");
    expect(namedWorkspaceById(id)).toMatchObject({ saved: true, open: false });
  });

  it("keeps an unsaved one when a non-interactive close has no discard", async () => {
    const id = createNamedWorkspace({ createdBy: "person" });
    expect(await closeNamedWorkspace(id, { interactive: false })).toBe("cancelled");
    expect(namedWorkspaceById(id)?.open).toBe(true);
  });

  it("restores the saved agents when a saved one closes with discard", async () => {
    const id = createNamedWorkspace({ createdBy: "person" });
    await saveNamedWorkspace(id);
    setNamedWorkspaceAgents(id, [AGENT]);
    expect(namedWorkspaceById(id)?.dirty).toBe(true);
    await closeNamedWorkspace(id, { discard: true, interactive: false });
    expect(namedWorkspaceById(id)).toMatchObject({ agents: [], dirty: false, open: false });
  });
});

describe("order", () => {
  it("lists open rows first, then saved ones, most recently opened first", async () => {
    const a = createNamedWorkspace({ name: "A", createdBy: "person" });
    const b = createNamedWorkspace({ name: "B", createdBy: "person" });
    const c = createNamedWorkspace({ name: "C", createdBy: "person" });
    for (const id of [a, b, c]) await saveNamedWorkspace(id);
    await closeNamedWorkspace(a, { interactive: false });
    await closeNamedWorkspace(b, { interactive: false });
    openNamedWorkspace(a);
    await closeNamedWorkspace(a, { interactive: false });
    expect(namedWorkspaceRows().map((r) => r.id)).toEqual([c, a, b]);
  });
});

describe("rename, duplicate, delete", () => {
  it("renames, duplicates as an unsaved copy and deletes the saved record", async () => {
    const id = createNamedWorkspace({ name: "Gamma", createdBy: "person" });
    setNamedWorkspaceAgents(id, [AGENT]);
    await saveNamedWorkspace(id);
    createNamedWorkspace({ name: "Taken", createdBy: "person" });
    expect(namedWorkspaceNameTaken("taken", id)).toBe(true);
    await expect(renameNamedWorkspace(id, "Taken")).rejects.toThrow("already exists");
    await renameNamedWorkspace(id, "Delta");
    expect(namedWorkspaceByName("delta")?.id).toBe(id);
    const copy = duplicateNamedWorkspace(id);
    expect(namedWorkspaceById(copy)).toMatchObject({
      name: "Delta copy",
      saved: false,
      agents: [AGENT],
    });
    await deleteNamedWorkspace(id);
    await loadNamedWorkspaces();
    expect(namedWorkspaceById(id)).toBeUndefined();
    expect(namedWorkspaceById(copy)).toBeDefined();
  });
});

describe("loadNamedWorkspaces", () => {
  it("reads saved records closed from an installed backend", async () => {
    const record: SavedNamedWorkspace = {
      id: "ws:kept",
      name: "Kept",
      createdAtMs: 1,
      savedAtMs: 2,
      lastOpenedAtMs: 3,
      createdBy: "person",
      agents: [AGENT],
    };
    setNamedWorkspacesPersistence({
      list: async () => [record],
      put: async () => {},
      delete: async () => {},
    });
    await loadNamedWorkspaces();
    expect(namedWorkspaceById("ws:kept")).toMatchObject({ saved: true, open: false });
  });
});

describe("useNamedWorkspaces", () => {
  it("re-renders with each change", () => {
    const { result } = renderHook(() => useNamedWorkspaces());
    expect(result.current).toEqual([]);
    act(() => {
      createNamedWorkspace({ name: "Live", createdBy: "person" });
    });
    expect(result.current.map((r) => r.name)).toEqual(["Live"]);
  });
});
