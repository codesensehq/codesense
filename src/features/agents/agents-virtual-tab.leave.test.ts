// SPDX-License-Identifier: MIT
/**
 * Opening an agent's Running, editor or editor section from outside the Agents tab moves to that
 * agent behind the unsaved-changes guard: while another agent's form is dirty, the view and the
 * form stay as they are until the person confirms. Confirm shows where they asked to go; Cancel
 * leaves everything, and the view change never runs.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/open-management-tab", () => ({ openManagementTab: vi.fn() }));

import type { AgentRow } from "@/tauri/commands";

import { openAgentEditor, openAgentEditSection, openAgentRunning } from "./agents-virtual-tab";
import { useAgentsStore } from "./stores/agents-store";

const DIRTY = "acme/dev";
const OTHER = "acme/scribe";
const row = (key: string) => ({ key, name: key, description: "", archived: false }) as AgentRow;
const agents = () => useAgentsStore.getState();

/** The editor open on `DIRTY` with an unsaved edit. */
function editingDirty() {
  useAgentsStore.setState({
    rows: [row(DIRTY), row(OTHER)],
    selectedKey: DIRTY,
    creating: false,
    view: "edit",
    formDirty: true,
    pendingLeave: null,
    capFocusKey: null,
    request: null,
    tabView: "agents",
  });
}

const opens: [string, (key: string) => unknown, string][] = [
  ["openAgentRunning", (key) => openAgentRunning(key), "running"],
  ["openAgentEditor", (key) => openAgentEditor(key), "edit"],
  ["openAgentEditSection", (key) => openAgentEditSection(key, "runs-on"), "edit"],
];

beforeEach(editingDirty);

describe.each(opens)("%s past another agent's unsaved edit", (_, open, view) => {
  it("leaves the view and the form as they were and asks first", async () => {
    useAgentsStore.setState({ view: "overview" });
    await open(OTHER);
    expect(agents().selectedKey).toBe(DIRTY);
    expect(agents().view).toBe("overview");
    expect(agents().formDirty).toBe(true);
    expect(agents().pendingLeave).toMatchObject({ kind: "select", key: OTHER });
  });

  it("shows where it was asked to go once the person confirms", async () => {
    useAgentsStore.setState({ view: "overview" });
    await open(OTHER);
    agents().confirmLeave();
    expect(agents().selectedKey).toBe(OTHER);
    expect(agents().view).toBe(view);
    expect(agents().pendingLeave).toBeNull();
  });

  it("changes nothing when the person cancels, then or later", async () => {
    useAgentsStore.setState({ view: "overview" });
    await open(OTHER);
    agents().cancelLeave();
    expect(agents().selectedKey).toBe(DIRTY);
    expect(agents().view).toBe("overview");
    expect(agents().request).toBeNull();
    // A later plain move to the agent runs no leftover view change.
    agents().setFormDirty(false);
    agents().select(OTHER);
    expect(agents().view).toBe("overview");
  });

  it("drops the move and its view change when the form turns clean while it waits", async () => {
    useAgentsStore.setState({ view: "overview" });
    await open(OTHER);
    agents().setFormDirty(false);
    expect(agents().pendingLeave).toBeNull();
    agents().select(OTHER);
    expect(agents().view).toBe("overview");
  });

  it("with a clean form, shows it at once", async () => {
    useAgentsStore.setState({ view: "overview", formDirty: false });
    await open(OTHER);
    expect(agents().selectedKey).toBe(OTHER);
    expect(agents().view).toBe(view);
    expect(agents().pendingLeave).toBeNull();
  });
});

describe("a parked move", () => {
  it("asked for twice waits as one, and Confirm runs its view change once", async () => {
    useAgentsStore.setState({ view: "overview" });
    const showRunning = vi.spyOn(agents(), "showRunning");
    await openAgentRunning(OTHER);
    await openAgentRunning(OTHER);
    expect(agents().pendingLeave).toMatchObject({ kind: "select", key: OTHER });
    agents().confirmLeave();
    expect(agents().view).toBe("running");
    expect(showRunning).toHaveBeenCalledTimes(1);
    showRunning.mockRestore();
  });

  it("never runs its continuation when the select is refused", () => {
    const then = vi.fn();
    agents().select(OTHER, then);
    expect(then).not.toHaveBeenCalled();
    agents().cancelLeave();
    expect(then).not.toHaveBeenCalled();
  });

  it("runs its continuation once the select is applied", () => {
    const then = vi.fn();
    agents().select(OTHER, then);
    agents().confirmLeave();
    expect(then).toHaveBeenCalledTimes(1);
  });
});
