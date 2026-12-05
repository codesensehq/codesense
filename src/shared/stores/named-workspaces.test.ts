// SPDX-License-Identifier: MIT
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeNamedWorkspace,
  createNamedWorkspace,
  deleteNamedWorkspace,
  duplicateNamedWorkspace,
  ensureForemanWorkspace,
  FOREMAN_WORKSPACE_STAYS,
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
  setDiscardedAgentsStopper,
  setDiscardedTabsDropper,
  setNamedWorkspaceTabs,
  setNamedWorkspacesPersistence,
  TABS_SAVE_DELAY_MS,
  touchNamedWorkspace,
  useNamedWorkspaces,
  type NamedWorkspacesPersistence,
  type SavedNamedWorkspace,
} from "./named-workspaces";
import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";

let t = 1000;
beforeEach(() => {
  t = 1000;
  resetNamedWorkspacesForTests(() => (t += 10));
});
afterEach(() => resetNamedWorkspacesForTests());

/** Drops the in-memory rows but keeps what the backend holds, like an app restart. */
function resetRowsKeepingBackend(): void {
  const backend = captured;
  resetNamedWorkspacesForTests(() => (t += 10));
  setNamedWorkspacesPersistence(backend);
}

let captured: NamedWorkspacesPersistence;
beforeEach(() => {
  const records = new Map<string, SavedNamedWorkspace>();
  captured = {
    list: async () => [...records.values()],
    put: async (r) => void records.set(r.id, structuredClone(r)),
    delete: async (id) => void records.delete(id),
  };
  setNamedWorkspacesPersistence(captured);
});

const AGENT = { agentKey: "claude", cwd: "/repo", cliSessionId: "abc" };

describe("createNamedWorkspace", () => {
  it("makes an open, unsaved, dirty workspace with a default name and a slug id", () => {
    const id = createNamedWorkspace({ createdBy: "person" });
    expect(id).toBe("ws:untitled-1");
    expect(namedWorkspaceById(id)).toMatchObject({
      name: "Untitled 1",
      saved: false,
      open: true,
    });
    expect(createNamedWorkspace({ createdBy: "person" })).toBe("ws:untitled-2");
  });

  it("adds -2 to an id whose slug is taken", () => {
    expect(createNamedWorkspace({ name: "Bug hunt", createdBy: "person" })).toBe("ws:bug-hunt");
    expect(createNamedWorkspace({ name: "bug  hunt!", createdBy: "person" })).toBe("ws:bug-hunt-2");
  });

  it("keeps a long name's slug, clash suffix included, to 64 characters", () => {
    const long = "a".repeat(80);
    expect(createNamedWorkspace({ name: long, createdBy: "person" })).toBe(`ws:${"a".repeat(64)}`);
    expect(createNamedWorkspace({ name: `${long} 2`, createdBy: "person" })).toBe(
      `ws:${"a".repeat(62)}-2`,
    );
  });
});

describe("save and close", () => {
  it("saves a workspace and reloads it closed from the backend", async () => {
    const id = createNamedWorkspace({ name: "Alpha", createdBy: "person" });
    setNamedWorkspaceAgents(id, [AGENT]);
    await saveNamedWorkspace(id);
    expect(namedWorkspaceById(id)).toMatchObject({ saved: true });
    expect(await closeNamedWorkspace(id, { interactive: true })).toBe("closed");
    expect(namedWorkspaceById(id)).toMatchObject({ saved: true, open: false });
    expect(openNamedWorkspace(id)).toEqual([AGENT]);
  });

  it("discards an unsaved workspace with no prompt, stopping only agents launched into it", async () => {
    let asked = false;
    const stopped: string[] = [];
    setDiscardedAgentsStopper((agents) => stopped.push(...agents.map((a) => a.agentKey)));
    setCloseUnsavedPrompt(async () => {
      asked = true;
      return "save";
    });
    const id = createNamedWorkspace({ createdBy: { agentSession: "s1" } });
    setNamedWorkspaceAgents(id, [
      { agentKey: "pip", cwd: "/repo", launchedHere: true },
      { agentKey: "adopted", cwd: "/repo" },
    ]);
    expect(await closeNamedWorkspace(id, { discard: true, interactive: true })).toBe("discarded");
    expect(asked).toBe(false);
    expect(stopped).toEqual(["pip"]);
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

  it("autosaves a saved workspace and closes it without stopping anything", async () => {
    const stopped: unknown[] = [];
    setDiscardedAgentsStopper((agents) => stopped.push(...agents));
    const id = createNamedWorkspace({ createdBy: "person" });
    await saveNamedWorkspace(id);
    setNamedWorkspaceAgents(id, [{ ...AGENT, launchedHere: true }]);
    expect(await closeNamedWorkspace(id, { discard: true, interactive: false })).toBe("closed");
    expect(stopped).toEqual([]);
    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    expect(namedWorkspaceById(id)?.agents).toEqual([{ ...AGENT, launchedHere: true }]);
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

describe("joined tabs", () => {
  const TABS = { keys: ["doc:acme:core/README.md", "party:ws:lobby"], active: "party:ws:lobby" };

  it("save captures the joined tabs and reopen hands them back after a restart", async () => {
    const id = createNamedWorkspace({ name: "Tabs", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    expect((await captured.list()).length).toBe(0);
    await saveNamedWorkspace(id);
    expect((await captured.list())[0]?.tabs).toEqual(TABS);

    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    openNamedWorkspace(id);
    expect(namedWorkspaceById(id)?.tabs).toEqual(TABS);
  });

  it("a saved workspace autosaves once its tabs settle, and no keys clears them", async () => {
    vi.useFakeTimers();
    try {
      const id = createNamedWorkspace({ name: "Auto", createdBy: "person" });
      await saveNamedWorkspace(id);
      const put = vi.spyOn(captured, "put");
      setNamedWorkspaceTabs(id, { keys: ["party:ws:lobby"] });
      setNamedWorkspaceTabs(id, TABS);
      expect(put).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(TABS_SAVE_DELAY_MS);
      expect(put).toHaveBeenCalledTimes(1);
      expect((await captured.list())[0]?.tabs).toEqual(TABS);
      setNamedWorkspaceTabs(id, { keys: [] });
      await vi.advanceTimersByTimeAsync(TABS_SAVE_DELAY_MS);
      expect((await captured.list())[0]).not.toHaveProperty("tabs");
    } finally {
      vi.useRealTimers();
    }
  });

  it("closing saves a tab change still settling; deleting cancels it", async () => {
    vi.useFakeTimers();
    try {
      const id = createNamedWorkspace({ name: "Settle", createdBy: "person" });
      await saveNamedWorkspace(id);
      setNamedWorkspaceTabs(id, TABS);
      expect(await closeNamedWorkspace(id, { interactive: false })).toBe("closed");
      expect((await captured.list())[0]?.tabs).toEqual(TABS);

      openNamedWorkspace(id);
      setNamedWorkspaceTabs(id, { keys: ["party:ws:lobby"] });
      await deleteNamedWorkspace(id);
      await vi.advanceTimersByTimeAsync(TABS_SAVE_DELAY_MS);
      expect(await captured.list()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("duplicate copies the joined tabs", () => {
    const id = createNamedWorkspace({ name: "Source", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    const copy = duplicateNamedWorkspace(id);
    expect(namedWorkspaceById(copy)?.tabs).toEqual(TABS);
  });

  it("discard drops the joined tabs", async () => {
    const dropped: string[] = [];
    setDiscardedTabsDropper((id) => dropped.push(id));
    const id = createNamedWorkspace({ name: "Gone", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    expect(await closeNamedWorkspace(id, { discard: true, interactive: false })).toBe("discarded");
    expect(dropped).toEqual([id]);
  });

  it("closing a saved workspace keeps its tabs", async () => {
    const dropped: string[] = [];
    setDiscardedTabsDropper((id) => dropped.push(id));
    const id = createNamedWorkspace({ name: "Kept", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    await saveNamedWorkspace(id);
    expect(await closeNamedWorkspace(id, { interactive: false })).toBe("closed");
    expect(dropped).toEqual([]);
    expect((await captured.list())[0]?.tabs).toEqual(TABS);
  });
});

describe("the Foreman workspace", () => {
  const FOREMAN = { agentKey: "docs/team/foreman", cwd: "/docs", name: "Foreman" };

  it("is made once, saved and closed, running the Foreman", async () => {
    await ensureForemanWorkspace(FOREMAN);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({
      name: "Foreman",
      saved: true,
      open: false,
      agents: [FOREMAN],
    });
    expect((await captured.list()).map((r) => r.id)).toEqual([FOREMAN_WORKSPACE_ID]);
  });

  it("leaves an existing record running it exactly as it is", async () => {
    await ensureForemanWorkspace(FOREMAN);
    renameNamedWorkspace(FOREMAN_WORKSPACE_ID, "Home");
    setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, [{ ...FOREMAN, cliSessionId: "c1" }]);
    const before = namedWorkspaceById(FOREMAN_WORKSPACE_ID);
    await ensureForemanWorkspace({ ...FOREMAN, cwd: "/elsewhere" });
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toEqual(before);
  });

  it("gets its agent back when the record has lost it, keeping the rest", async () => {
    await ensureForemanWorkspace(FOREMAN);
    renameNamedWorkspace(FOREMAN_WORKSPACE_ID, "Home");
    const shell = { agentKey: "terminal", cwd: "/docs", sessionId: "s1" };
    setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, [shell]);
    await ensureForemanWorkspace(FOREMAN);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({
      name: "Home",
      agents: [shell, FOREMAN],
    });
    expect((await captured.list())[0]?.agents).toEqual([shell, FOREMAN]);
  });

  it("keeps one saved before a restart, after loading", async () => {
    await ensureForemanWorkspace(FOREMAN);
    renameNamedWorkspace(FOREMAN_WORKSPACE_ID, "Home");
    await new Promise((r) => setTimeout(r));
    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    await ensureForemanWorkspace(FOREMAN);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.name).toBe("Home");
  });

  it("is kept for this run when saving it fails", async () => {
    setNamedWorkspacesPersistence({
      ...captured,
      put: async () => {
        throw new Error("disk full");
      },
    });
    await ensureForemanWorkspace(FOREMAN);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)?.agents).toEqual([FOREMAN]);
  });

  it("is never deleted or closed", async () => {
    await ensureForemanWorkspace(FOREMAN);
    openNamedWorkspace(FOREMAN_WORKSPACE_ID);
    await expect(deleteNamedWorkspace(FOREMAN_WORKSPACE_ID)).rejects.toThrow(
      FOREMAN_WORKSPACE_STAYS,
    );
    await expect(
      closeNamedWorkspace(FOREMAN_WORKSPACE_ID, { discard: true, interactive: false }),
    ).rejects.toThrow(FOREMAN_WORKSPACE_STAYS);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({ saved: true, open: true });
    expect((await captured.list()).map((r) => r.id)).toEqual([FOREMAN_WORKSPACE_ID]);
  });

  it("no name a person gives makes its id", () => {
    for (const name of ["Foreman", "Foreman--Home", "foreman home", "Foreman: home"]) {
      expect(createNamedWorkspace({ name, createdBy: "person" })).not.toBe(FOREMAN_WORKSPACE_ID);
    }
  });
});

describe("last use", () => {
  it("stamps a landing and a close, and persists both stamps", async () => {
    const puts: SavedNamedWorkspace[] = [];
    setNamedWorkspacesPersistence({
      list: async () => [],
      put: async (r) => void puts.push(structuredClone(r)),
      delete: async () => {},
    });
    const id = createNamedWorkspace({ name: "A", createdBy: "person" });
    await saveNamedWorkspace(id);
    const before = namedWorkspaceById(id)!.lastUsedAtMs;
    expect(touchNamedWorkspace(id)).toBe(true);
    const landed = namedWorkspaceById(id)!.lastUsedAtMs;
    expect(landed).toBeGreaterThan(before);
    expect(puts.at(-1)).toMatchObject({ lastUsedAtMs: landed, lastOpenedAtMs: landed });
    await closeNamedWorkspace(id, { interactive: false });
    expect(namedWorkspaceById(id)!.lastUsedAtMs).toBeGreaterThan(landed);
  });

  it("reads a record from before last use as last used when it was opened", async () => {
    setNamedWorkspacesPersistence({
      list: async () => [
        {
          id: "ws:old",
          name: "Old",
          createdAtMs: 1,
          savedAtMs: 2,
          lastOpenedAtMs: 7,
          createdBy: "person",
          agents: [],
        },
      ],
      put: async () => {},
      delete: async () => {},
    });
    await loadNamedWorkspaces();
    expect(namedWorkspaceById("ws:old")!.lastUsedAtMs).toBe(7);
  });

  it("says no for a workspace with no record", () => {
    expect(touchNamedWorkspace("story-1")).toBe(false);
  });
});
