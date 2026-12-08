// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));
const focusTerminal = vi.hoisted(() => vi.fn());
vi.mock("./focus-cascade", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./focus-cascade")>()),
  focusActiveWorkspaceTerminal: focusTerminal,
}));

import {
  closeNamedWorkspace,
  createNamedWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { registerSlotArea, useSlotAreas } from "@/features/shell/slots/slot-areas";

import {
  activeNamedWorkspace,
  closeNamedWorkspaceTile,
  deleteNamedWorkspaceTile,
  deleteStopsText,
  nameNamedWorkspace,
  newNamedWorkspace,
  openSavedInArea,
  openSavedNamedWorkspace,
  resumeArgs,
  showNamedWorkspace,
  TERMINAL_AGENT,
  workspaceNameProblem,
} from "./named-workspaces-app";

const TEAM = "acme:default";

const initial = useViewerStore.getState();
beforeEach(() => resetNamedWorkspacesForTests());
afterEach(() => {
  resetNamedWorkspacesForTests();
  useViewerStore.setState(initial, true);
});

describe("newNamedWorkspace", () => {
  it("opens a focused Untitled workspace for a person and an unfocused one for an agent", async () => {
    const open = vi.fn();
    useViewerStore.setState({ openWorkspace: open });
    const mine = await newNamedWorkspace(TEAM, { cwd: "/repo" });
    expect(mine).toBe("ws:untitled-1");
    expect(open).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: "named", workspaceId: mine, cwd: "/repo", focus: true }),
    );
    await newNamedWorkspace(TEAM, { cwd: "/repo", createdBy: { agentSession: "s1" } });
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ focus: false }));
  });
});

describe("closing and deleting", () => {
  it("closes a new workspace with no question, and keeps it", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ openWorkspace: vi.fn(), requestCloseWorkspace: hide });
    const id = (await newNamedWorkspace(TEAM, { cwd: "/repo" }))!;
    await closeNamedWorkspaceTile(TEAM, id);
    expect(hide).toHaveBeenCalledWith(TEAM, id);
    expect(namedWorkspaceById(id)).toMatchObject({ open: false });
  });

  it("closes an open workspace before deleting it", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ requestCloseWorkspace: hide });
    const id = createNamedWorkspace({ name: "Gone", createdBy: "person" });
    await deleteNamedWorkspaceTile(TEAM, id);
    expect(hide).toHaveBeenCalledWith(TEAM, id);
    expect(namedWorkspaceById(id)).toBeUndefined();
  });
});

describe("reopening a saved workspace", () => {
  async function savedClosed(): Promise<string> {
    useViewerStore.setState({ openWorkspace: vi.fn() });
    const id = createNamedWorkspace({ name: "Release prep", cwd: "/repo", createdBy: "person" });
    closeNamedWorkspace(id);
    focusTerminal.mockClear();
    return id;
  }

  it("the person's open from the Workspaces list puts the keyboard in its terminal", async () => {
    const id = await savedClosed();
    await openSavedNamedWorkspace(TEAM, id);
    expect(focusTerminal).toHaveBeenCalledWith(TEAM);
  });

  it("an agent's show opens it without taking the keyboard", async () => {
    const id = await savedClosed();
    expect(await showNamedWorkspace(TEAM, id)).toBe(true);
    expect(namedWorkspaceById(id)?.open).toBe(true);
    expect(focusTerminal).not.toHaveBeenCalled();
  });
});

describe("opening a saved workspace in an area", () => {
  const unregister: (() => void)[] = [];
  beforeEach(() => {
    unregister.push(registerSlotArea({ id: "main", primary: true }));
    unregister.push(registerSlotArea({ id: "bottom", primary: false }));
  });
  afterEach(() => {
    for (const off of unregister.splice(0)) off();
    useSlotAreas.setState({ areas: [], bindings: {} });
  });

  /** A saved, closed workspace, and an open that puts it in the store as the real one does. */
  async function savedClosed(opens = true) {
    const open = vi.fn((req: { teamKey: string; workspaceId: string; cwd: string }) => {
      if (!opens) return;
      const ws = { id: req.workspaceId, kind: "named", cwd: req.cwd, status: "ready" } as const;
      useViewerStore.setState((s) => ({
        workspaces: { ...s.workspaces, [req.teamKey]: [...(s.workspaces[req.teamKey] ?? []), ws] },
      }));
    });
    useViewerStore.setState({ openWorkspace: vi.fn() });
    const id = createNamedWorkspace({ name: "Release prep", cwd: "/repo", createdBy: "person" });
    closeNamedWorkspace(id);
    useViewerStore.setState({ openWorkspace: open as never });
    focusTerminal.mockClear();
    return { id, open };
  }

  it("opens it without taking the foreground or the keyboard, then shows it there", async () => {
    const { id, open } = await savedClosed();
    await openSavedInArea(TEAM, id, "bottom");
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: id, focus: false }));
    expect(focusTerminal).not.toHaveBeenCalled();
    const ws = useViewerStore.getState().workspaces[TEAM]!.find((w) => w.id === id)!;
    expect(useSlotAreas.getState().bindings).toEqual({ bottom: workspaceKey(TEAM, ws) });
  });

  it("when it doesn't open, binds nothing and says why", async () => {
    const { id } = await savedClosed(false);
    await expect(openSavedInArea(TEAM, id, "bottom")).rejects.toThrow(
      "it didn't open in this window.",
    );
    expect(useSlotAreas.getState().bindings).toEqual({});
  });

  it("when it is no longer saved, opens nothing and says why", async () => {
    const { open } = await savedClosed();
    await expect(openSavedInArea(TEAM, "ws:gone", "bottom")).rejects.toThrow(
      "it is no longer saved.",
    );
    expect(open).not.toHaveBeenCalled();
    expect(useSlotAreas.getState().bindings).toEqual({});
  });
});

describe("resumeArgs", () => {
  it("resumes a reopened Claude agent's conversation and starts another CLI fresh", () => {
    expect(resumeArgs("/bin/claude", "abc")).toEqual(["--resume", "abc"]);
    expect(resumeArgs("/bin/codex", "abc")).toEqual([]);
    expect(resumeArgs("/bin/claude", undefined)).toEqual([]);
  });
});

describe("names", () => {
  it("refuses an empty or taken name and renames to a free one", async () => {
    createNamedWorkspace({ name: "Alpha", createdBy: "person" });
    const b = createNamedWorkspace({ name: "Beta", createdBy: "person" });
    expect(workspaceNameProblem(" ", b)).toMatch(/Type a name/);
    expect(await nameNamedWorkspace(b, "alpha")).toBe("A workspace called alpha already exists");
    expect(await nameNamedWorkspace(b, "Gamma")).toBeNull();
    expect(namedWorkspaceById(b)).toMatchObject({ name: "Gamma" });
  });
});

describe("activeNamedWorkspace", () => {
  it("names the team's active workspace only when it is a named one", () => {
    const id = createNamedWorkspace({ createdBy: "person" });
    useViewerStore.setState({ activeWorkspace: { [TEAM]: id } });
    expect(activeNamedWorkspace(TEAM)).toBe(id);
    useViewerStore.setState({ activeWorkspace: { [TEAM]: "generic:/repo" } });
    expect(activeNamedWorkspace(TEAM)).toBeUndefined();
  });
});

describe("deleteStopsText", () => {
  it("names the agents and counts the terminals Delete stops", () => {
    expect(
      deleteStopsText([
        { agentKey: "claude", cwd: "/r", name: "Pip" },
        { agentKey: TERMINAL_AGENT, cwd: "/r", name: "Terminal 1" },
      ]),
    ).toBe("Delete stops Pip and 1 terminal.");
    expect(deleteStopsText([])).toMatch(/keep running/);
  });
});
