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
  setNamedWorkspaceAgents,
  setDeletedAgentsStopper,
  setDeletedTabsDropper,
  setNamedWorkspaceFolder,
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

/** Lets the store's background writes land. */
const settle = () => new Promise<void>((r) => setTimeout(r));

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

const AGENT = { agentKey: "claude", cwd: "/repo", resumeArgs: ["--resume", "abc"] };

describe("createNamedWorkspace", () => {
  it("makes an open workspace with a default name and a slug id", () => {
    const id = createNamedWorkspace({ createdBy: "person" });
    expect(id).toBe("ws:untitled-1");
    expect(namedWorkspaceById(id)).toMatchObject({ name: "Untitled 1", open: true });
    expect(namedWorkspaceById(id)).not.toHaveProperty("saved");
    expect(createNamedWorkspace({ createdBy: "person" })).toBe("ws:untitled-2");
  });

  it("persists the workspace at once, so a restart shows it", async () => {
    const id = createNamedWorkspace({ name: "Fresh", createdBy: "person" });
    await settle();
    expect((await captured.list()).map((r) => r.id)).toEqual([id]);
    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    expect(namedWorkspaceById(id)).toMatchObject({ name: "Fresh", open: false });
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

describe("close", () => {
  it("closes a workspace with no question and keeps it, with its agents", async () => {
    const id = createNamedWorkspace({ name: "Alpha", createdBy: "person" });
    setNamedWorkspaceAgents(id, [AGENT]);
    closeNamedWorkspace(id);
    expect(namedWorkspaceById(id)).toMatchObject({ open: false });
    await settle();
    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    expect(openNamedWorkspace(id)).toEqual([AGENT]);
  });

  it("closes a workspace created by an agent just the same, stopping nothing", async () => {
    const stopped: unknown[] = [];
    setDeletedAgentsStopper((agents) => stopped.push(...agents));
    const id = createNamedWorkspace({ createdBy: { agentSession: "s1" } });
    setNamedWorkspaceAgents(id, [{ ...AGENT, launchedHere: true }]);
    closeNamedWorkspace(id);
    expect(stopped).toEqual([]);
    expect(namedWorkspaceById(id)).toMatchObject({ open: false });
    await settle();
    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    expect(namedWorkspaceById(id)?.agents).toEqual([{ ...AGENT, launchedHere: true }]);
  });

  it("autosaves each change to the agents", async () => {
    const id = createNamedWorkspace({ name: "Auto", createdBy: "person" });
    setNamedWorkspaceAgents(id, [AGENT]);
    await settle();
    expect((await captured.list())[0]?.agents).toEqual([AGENT]);
  });

  it("loads a record with no saved field as a workspace", async () => {
    setNamedWorkspacesPersistence({
      list: async () => [
        {
          id: "ws:old",
          name: "Old",
          createdAtMs: 1,
          savedAtMs: 2,
          lastOpenedAtMs: 3,
          createdBy: "person",
          agents: [],
        },
      ],
      put: async () => {},
      delete: async () => {},
    });
    await loadNamedWorkspaces();
    expect(namedWorkspaceRows().map((r) => r.id)).toEqual(["ws:old"]);
  });
});

describe("order", () => {
  it("lists open rows first, then closed ones, most recently opened first", async () => {
    const a = createNamedWorkspace({ name: "A", createdBy: "person" });
    const b = createNamedWorkspace({ name: "B", createdBy: "person" });
    const c = createNamedWorkspace({ name: "C", createdBy: "person" });
    closeNamedWorkspace(a);
    closeNamedWorkspace(b);
    openNamedWorkspace(a);
    closeNamedWorkspace(a);
    expect(namedWorkspaceRows().map((r) => r.id)).toEqual([c, a, b]);
  });
});

describe("rename, duplicate, delete", () => {
  it("renames, duplicates as a saved copy and deletes the record", async () => {
    const id = createNamedWorkspace({ name: "Gamma", createdBy: "person" });
    setNamedWorkspaceAgents(id, [AGENT]);
    createNamedWorkspace({ name: "Taken", createdBy: "person" });
    expect(namedWorkspaceNameTaken("taken", id)).toBe(true);
    await expect(renameNamedWorkspace(id, "Taken")).rejects.toThrow("already exists");
    await renameNamedWorkspace(id, "Delta");
    expect(namedWorkspaceByName("delta")?.id).toBe(id);
    const copy = duplicateNamedWorkspace(id);
    expect(namedWorkspaceById(copy)).toMatchObject({
      name: "Delta copy",
      agents: [AGENT],
    });
    await settle();
    expect((await captured.list()).find((r) => r.id === copy)?.agents).toEqual([AGENT]);
    await deleteNamedWorkspace(id);
    await loadNamedWorkspaces();
    expect(namedWorkspaceById(id)).toBeUndefined();
    expect(namedWorkspaceById(copy)).toBeDefined();
  });

  it("a rename whose save fails keeps the old name", async () => {
    const id = createNamedWorkspace({ name: "Gamma", createdBy: "person" });
    setNamedWorkspacesPersistence({
      list: async () => [],
      put: async () => {
        throw new Error("disk full");
      },
      delete: async () => {},
    });
    await expect(renameNamedWorkspace(id, "Delta")).rejects.toThrow("disk full");
    expect(namedWorkspaceById(id)?.name).toBe("Gamma");
    expect(namedWorkspaceByName("delta")).toBeUndefined();
  });

  it("delete stops only the agents launched into it and drops its tabs", async () => {
    const stopped: string[] = [];
    const dropped: string[] = [];
    setDeletedAgentsStopper((agents) => stopped.push(...agents.map((a) => a.agentKey)));
    setDeletedTabsDropper((id) => dropped.push(id));
    const id = createNamedWorkspace({ createdBy: "person" });
    setNamedWorkspaceAgents(id, [
      { agentKey: "pip", cwd: "/repo", launchedHere: true },
      { agentKey: "adopted", cwd: "/repo" },
    ]);
    await deleteNamedWorkspace(id);
    expect(stopped).toEqual(["pip"]);
    expect(dropped).toEqual([id]);
    expect(namedWorkspaceById(id)).toBeUndefined();
    expect(await captured.list()).toEqual([]);
  });

  it("a close never deletes: only delete removes a workspace", async () => {
    const id = createNamedWorkspace({ createdBy: { agentSession: "s1" } });
    closeNamedWorkspace(id);
    await settle();
    expect(namedWorkspaceById(id)).toBeDefined();
    expect((await captured.list()).map((r) => r.id)).toEqual([id]);
  });
});

/** A backend whose writes land only when the test lets them, in any order it picks: the Tauri
 *  one runs each on its own thread, so a later write can finish first. */
function heldBackend() {
  const records = new Map<string, SavedNamedWorkspace>();
  const held: Array<{ land: () => void; what: string }> = [];
  let writing = 0;
  let overlapped = false;
  const hold = (what: string, land: () => void) =>
    new Promise<void>((resolve) => {
      if (++writing > 1) overlapped = true;
      held.push({
        what,
        land: () => {
          land();
          writing -= 1;
          resolve();
        },
      });
    });
  const backend: NamedWorkspacesPersistence = {
    list: async () => [...records.values()],
    put: (r) =>
      hold(`put ${r.name} ${r.agents.length}`, () => records.set(r.id, structuredClone(r))),
    delete: (id) => hold(`delete`, () => records.delete(id)),
  };
  /** Lands the oldest held write, once the store has queued what it will. */
  const landNext = async () => {
    await settle();
    held.shift()?.land();
    await settle();
  };
  return { backend, records, held, landNext, overlapped: () => overlapped };
}

describe("one writer per workspace", () => {
  it("writes one save at a time, so an older copy never lands over a newer one", async () => {
    const disk = heldBackend();
    setNamedWorkspacesPersistence(disk.backend);
    const id = createNamedWorkspace({ name: "Gamma", createdBy: "person" });
    // An open_workspace saves the new workspace, then at once again with its agent.
    setNamedWorkspaceAgents(id, [AGENT]);
    while (disk.held.length > 0 || (await settle(), disk.held.length > 0)) await disk.landNext();
    expect(disk.overlapped()).toBe(false);
    expect(disk.records.get(id)?.agents).toEqual([AGENT]);
  });

  it("a delete waits for a save in flight, and nothing writes the workspace back after it", async () => {
    const disk = heldBackend();
    setNamedWorkspacesPersistence(disk.backend);
    const id = createNamedWorkspace({ name: "Gamma", createdBy: "person" });
    const gone = deleteNamedWorkspace(id);
    // A tab or a landing stamps the record while the delete runs.
    touchNamedWorkspace(id);
    while (disk.held.length > 0 || (await settle(), disk.held.length > 0)) await disk.landNext();
    await gone;
    await settle();
    expect(disk.overlapped()).toBe(false);
    expect(disk.records.has(id)).toBe(false);
  });

  it("a save queued after a rename writes the new name", async () => {
    const disk = heldBackend();
    setNamedWorkspacesPersistence(disk.backend);
    const id = createNamedWorkspace({ name: "Gamma", createdBy: "person" });
    const renamed = renameNamedWorkspace(id, "Delta");
    setNamedWorkspaceAgents(id, [AGENT]);
    while (disk.held.length > 0 || (await settle(), disk.held.length > 0)) await disk.landNext();
    await renamed;
    expect(disk.records.get(id)).toMatchObject({ name: "Delta", agents: [AGENT] });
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
    expect(namedWorkspaceById("ws:kept")).toMatchObject({ open: false });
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

  it("autosave captures the joined tabs and reopen hands them back after a restart", async () => {
    const id = createNamedWorkspace({ name: "Tabs", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    await vi.waitFor(async () => expect((await captured.list())[0]?.tabs).toEqual(TABS), {
      timeout: TABS_SAVE_DELAY_MS * 4,
    });

    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    openNamedWorkspace(id);
    expect(namedWorkspaceById(id)?.tabs).toEqual(TABS);
  });

  it("a workspace autosaves once its tabs settle, and no keys clears them", async () => {
    vi.useFakeTimers();
    try {
      const id = createNamedWorkspace({ name: "Auto", createdBy: "person" });
      await vi.advanceTimersByTimeAsync(0);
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
      setNamedWorkspaceTabs(id, TABS);
      closeNamedWorkspace(id);
      await vi.advanceTimersByTimeAsync(0);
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

  it("duplicate keeps the folder link, and an unlink", () => {
    const linked = createNamedWorkspace({ name: "Linked", createdBy: "person" });
    setNamedWorkspaceFolder(linked, "/ctx/core/invoice-app");
    expect(namedWorkspaceById(duplicateNamedWorkspace(linked))?.folder).toBe(
      "/ctx/core/invoice-app",
    );
    const unlinked = createNamedWorkspace({ name: "Unlinked", createdBy: "person" });
    setNamedWorkspaceFolder(unlinked, null);
    expect(namedWorkspaceById(duplicateNamedWorkspace(unlinked))?.folder).toBe("");
  });

  it("duplicate copies the joined tabs", () => {
    const id = createNamedWorkspace({ name: "Source", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    const copy = duplicateNamedWorkspace(id);
    expect(namedWorkspaceById(copy)?.tabs).toEqual(TABS);
  });

  it("closing a workspace keeps its tabs", async () => {
    const dropped: string[] = [];
    setDeletedTabsDropper((id) => dropped.push(id));
    const id = createNamedWorkspace({ name: "Kept", createdBy: "person" });
    setNamedWorkspaceTabs(id, TABS);
    closeNamedWorkspace(id);
    await settle();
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
      open: false,
      agents: [FOREMAN],
    });
    expect((await captured.list()).map((r) => r.id)).toEqual([FOREMAN_WORKSPACE_ID]);
  });

  it("leaves an existing record running it exactly as it is", async () => {
    await ensureForemanWorkspace(FOREMAN);
    await renameNamedWorkspace(FOREMAN_WORKSPACE_ID, "Home");
    setNamedWorkspaceAgents(FOREMAN_WORKSPACE_ID, [{ ...FOREMAN, resumeArgs: ["--resume", "c1"] }]);
    const before = namedWorkspaceById(FOREMAN_WORKSPACE_ID);
    await ensureForemanWorkspace({ ...FOREMAN, cwd: "/elsewhere" });
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toEqual(before);
  });

  it("gets its agent back when the record has lost it, keeping the rest", async () => {
    await ensureForemanWorkspace(FOREMAN);
    await renameNamedWorkspace(FOREMAN_WORKSPACE_ID, "Home");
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
    await renameNamedWorkspace(FOREMAN_WORKSPACE_ID, "Home");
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

  it("is never deleted, and closes as any workspace", async () => {
    await ensureForemanWorkspace(FOREMAN);
    openNamedWorkspace(FOREMAN_WORKSPACE_ID);
    await expect(deleteNamedWorkspace(FOREMAN_WORKSPACE_ID)).rejects.toThrow(
      FOREMAN_WORKSPACE_STAYS,
    );
    closeNamedWorkspace(FOREMAN_WORKSPACE_ID);
    expect(namedWorkspaceById(FOREMAN_WORKSPACE_ID)).toMatchObject({ open: false });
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
    const before = namedWorkspaceById(id)!.lastUsedAtMs;
    expect(touchNamedWorkspace(id)).toBe(true);
    const landed = namedWorkspaceById(id)!.lastUsedAtMs;
    expect(landed).toBeGreaterThan(before);
    // Writes are queued per workspace: they land once the queue runs.
    await settle();
    expect(puts.at(-1)).toMatchObject({ lastUsedAtMs: landed, lastOpenedAtMs: landed });
    closeNamedWorkspace(id);
    const closed = namedWorkspaceById(id)!.lastUsedAtMs;
    expect(closed).toBeGreaterThan(landed);
    await settle();
    expect(puts.at(-1)).toMatchObject({ lastUsedAtMs: closed });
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

describe("the folder a workspace owns", () => {
  it("saves a link, and an unlink as owning none, so a restart keeps either", async () => {
    const id = createNamedWorkspace({ name: "Invoice app", createdBy: "person" });
    setNamedWorkspaceFolder(id, "/ctx/core/invoice-app");
    expect(namedWorkspaceById(id)?.folder).toBe("/ctx/core/invoice-app");
    await settle();
    expect((await captured.list())[0]?.folder).toBe("/ctx/core/invoice-app");

    setNamedWorkspaceFolder(id, null);
    await settle();
    resetRowsKeepingBackend();
    await loadNamedWorkspaces();
    expect(namedWorkspaceById(id)?.folder).toBe("");
  });
});
