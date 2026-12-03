// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/tiles-enabled", () => ({ tilesEnabled: async () => true }));

import {
  createNamedWorkspace,
  namedWorkspaceById,
  resetNamedWorkspacesForTests,
  saveNamedWorkspace,
  setCloseUnsavedPrompt,
} from "@/shared/stores/named-workspaces";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { discardStopsText } from "../components/close-unsaved-workspace-dialog";
import {
  activeNamedWorkspace,
  closeNamedWorkspaceTile,
  deleteNamedWorkspaceTile,
  nameNamedWorkspace,
  newNamedWorkspace,
  resumeArgs,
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
  it("keeps the tile when the person cancels, and closes it on Save", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ openWorkspace: vi.fn(), requestCloseWorkspace: hide });
    const id = (await newNamedWorkspace(TEAM, { cwd: "/repo" }))!;
    setCloseUnsavedPrompt(async () => "cancel");
    await closeNamedWorkspaceTile(TEAM, id);
    expect(hide).not.toHaveBeenCalled();
    setCloseUnsavedPrompt(async () => "save");
    await closeNamedWorkspaceTile(TEAM, id);
    expect(hide).toHaveBeenCalledWith(TEAM, id);
    expect(namedWorkspaceById(id)).toMatchObject({ saved: true, open: false });
  });

  it("closes an open workspace before deleting it", async () => {
    const hide = vi.fn();
    useViewerStore.setState({ requestCloseWorkspace: hide });
    const id = createNamedWorkspace({ name: "Gone", createdBy: "person" });
    await saveNamedWorkspace(id);
    await deleteNamedWorkspaceTile(TEAM, id);
    expect(hide).toHaveBeenCalledWith(TEAM, id);
    expect(namedWorkspaceById(id)).toBeUndefined();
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
  it("refuses an empty or taken name and saves under a free one", async () => {
    const a = createNamedWorkspace({ name: "Alpha", createdBy: "person" });
    const b = createNamedWorkspace({ name: "Beta", createdBy: "person" });
    expect(workspaceNameProblem(" ", b)).toMatch(/Type a name/);
    expect(await nameNamedWorkspace(b, "alpha", { save: true })).toBe(
      "A workspace called alpha already exists",
    );
    expect(await nameNamedWorkspace(b, "Gamma", { save: true })).toBeNull();
    expect(namedWorkspaceById(b)).toMatchObject({ name: "Gamma", saved: true });
    expect(namedWorkspaceById(a)?.saved).toBe(false);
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

describe("discardStopsText", () => {
  it("names the agents and counts the terminals Discard stops", () => {
    expect(
      discardStopsText([
        { agentKey: "claude", cwd: "/r", name: "Pip" },
        { agentKey: TERMINAL_AGENT, cwd: "/r", name: "Terminal 1" },
      ]),
    ).toBe("Discard stops Pip and 1 terminal.");
    expect(discardStopsText([])).toMatch(/stops nothing/);
  });
});
