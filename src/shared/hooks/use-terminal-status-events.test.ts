// SPDX-License-Identifier: MIT
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

// Capture the event handlers the hook registers so we can drive them directly.
const h = vi.hoisted(() => ({
  handlers: new Map<string, (e: { payload: unknown }) => void>(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (e: { payload: unknown }) => void) => {
    h.handlers.set(name, cb);
    return () => h.handlers.delete(name);
  }),
}));

import { useTerminalStatusEvents } from "@/shared/hooks/use-terminal-status-events";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { notePersonInput } from "@/shared/terminal/person-input";
import type { ActivitySnapshot, SessionListRow } from "@/tauri/commands";
import { TERMINAL_AI_STATUSES, TERMINAL_WIRE_STATUSES } from "@/shared/lib/terminal-ai-status";
import { isAskOnlyNeed } from "@/shared/lib/agent-state";

const row = (sessionId: string, state: string): SessionListRow =>
  ({ handle: `_worker/${sessionId}`, sessionId, state }) as SessionListRow;

function emit(name: string, payload: unknown) {
  const cb = h.handlers.get(name);
  if (!cb) throw new Error(`no handler registered for ${name}`);
  cb({ payload });
}

beforeEach(() => {
  h.handlers.clear();
  useViewerStore.setState({ aiStatusBySession: {}, progressBySession: {} });
});

describe("useTerminalStatusEvents (SLW-FX-17 AC-5/AC-6 listener contract)", () => {
  it("a valid terminal-status-update sets exactly that session's dot", () => {
    renderHook(() => useTerminalStatusEvents());
    emit("terminal-status-update", { tab_session_id: "shell-1", status: "running" });
    expect(useViewerStore.getState().aiStatusBySession["shell-1"]).toBe("running");
    // A different, untouched session's dot is unchanged (string-equality correlation).
    expect(useViewerStore.getState().aiStatusBySession["shell-2"]).toBeUndefined();
  });

  it("status 'idle' clears the dot (AC-6)", () => {
    useViewerStore.setState({ aiStatusBySession: { "shell-1": "running" } });
    renderHook(() => useTerminalStatusEvents());
    emit("terminal-status-update", { tab_session_id: "shell-1", status: "idle" });
    expect(useViewerStore.getState().aiStatusBySession["shell-1"]).toBeUndefined();
  });

  it("an unrecognized status is a no-op", () => {
    useViewerStore.setState({ aiStatusBySession: { "shell-1": "running" } });
    renderHook(() => useTerminalStatusEvents());
    emit("terminal-status-update", { tab_session_id: "shell-1", status: "bogus" });
    // Unchanged — the enum guard rejects it.
    expect(useViewerStore.getState().aiStatusBySession["shell-1"]).toBe("running");
  });

  it("pty-exit clears the session's dot (AC-6)", () => {
    useViewerStore.setState({ aiStatusBySession: { "shell-1": "done" } });
    renderHook(() => useTerminalStatusEvents());
    emit("pty-exit", { session_id: "shell-1" });
    expect(useViewerStore.getState().aiStatusBySession["shell-1"]).toBeUndefined();
  });

  it("SW-AM-4: pty-exit drops a stale IN-PROGRESS progress entry", () => {
    useViewerStore.setState({ progressBySession: { "shell-1": { phase: "dev", note: "wip" } } });
    renderHook(() => useTerminalStatusEvents());
    emit("pty-exit", { session_id: "shell-1" });
    expect(useViewerStore.getState().progressBySession["shell-1"]).toBeUndefined();
  });

  it("SW-AM-4 (AC-4): pty-exit KEEPS a settled summary so it survives to teardown", () => {
    useViewerStore.setState({
      progressBySession: { "shell-1": { phase: "done", note: "shipped", settled: true } },
    });
    renderHook(() => useTerminalStatusEvents());
    emit("pty-exit", { session_id: "shell-1" });
    expect(useViewerStore.getState().progressBySession["shell-1"]).toEqual({
      phase: "done",
      note: "shipped",
      settled: true,
    });
  });

  // The wire validator's accepted set is derived from `TERMINAL_WIRE_STATUSES`,
  // so the two lists cannot drift. Proven observably: every wire status sets the
  // stored status, `"idle"` clears it (accepted but not stored), and a status
  // outside the derived set is ignored — including the record-only dot states,
  // which reach the dot through the agent record, never the wire.
  it("accepts exactly the stored statuses plus 'idle' off the wire (status-union agreement)", () => {
    renderHook(() => useTerminalStatusEvents());
    for (const status of TERMINAL_WIRE_STATUSES) {
      emit("terminal-status-update", { tab_session_id: "s1", status });
      expect(useViewerStore.getState().aiStatusBySession["s1"]).toBe(status);
    }
    const recordOnly = TERMINAL_AI_STATUSES.filter(
      (s) => !(TERMINAL_WIRE_STATUSES as readonly string[]).includes(s),
    );
    expect(recordOnly).toEqual(["thinking", "crashed"]);
    for (const status of recordOnly) {
      emit("terminal-status-update", { tab_session_id: "s1", status });
      expect(useViewerStore.getState().aiStatusBySession["s1"]).toBe("needs-permission");
    }
    emit("terminal-status-update", { tab_session_id: "s1", status: "idle" });
    expect(useViewerStore.getState().aiStatusBySession["s1"]).toBeUndefined();
    useViewerStore.getState().setSessionAiStatus("s1", "running");
    emit("terminal-status-update", { tab_session_id: "s1", status: "bogus" });
    expect(useViewerStore.getState().aiStatusBySession["s1"]).toBe("running");
  });
});

describe("useTerminalStatusEvents: the hook's tool name reaches the agent record", () => {
  const record = (id: string) => useAgentStateStore.getState().bySession[id];

  it("an ask_user's own approval, the ask, then its close: never a CLI approval", () => {
    renderHook(() => useTerminalStatusEvents());
    const id = "ask-own-approval";
    emit("terminal-status-update", {
      tab_session_id: id,
      status: "running",
      hook_event: "UserPromptSubmit",
    });
    emit("terminal-status-update", {
      tab_session_id: id,
      status: "needs-permission",
      hook_event: "PermissionRequest",
      tool_name: "mcp__codesense__ask_user",
    });
    // The MCP bridge's event carries no tool name.
    emit("terminal-status-update", {
      tab_session_id: id,
      status: "needs-permission",
      source: "mcp",
      agent_signal: { kind: "ask-user" },
    });
    expect(isAskOnlyNeed(record(id)!)).toBe(true);
    emit("terminal-status-update", {
      tab_session_id: id,
      status: "running",
      source: "mcp",
      agent_signal: { kind: "ask-resolved" },
    });
    expect(record(id)!.state).not.toBe("needs-permission");
  });

  it("a hook event with no tool name still folds", () => {
    renderHook(() => useTerminalStatusEvents());
    const id = "no-tool-name";
    emit("terminal-status-update", {
      tab_session_id: id,
      status: "needs-permission",
      hook_event: "PermissionRequest",
    });
    expect(record(id)!.state).toBe("needs-permission");
  });
});

describe("the ask a PermissionRequest carries", () => {
  const ask = {
    runtime: "claude",
    tool: "Bash",
    preview: { kind: "command", text: "touch created.txt", cut: false, lines: 1 },
    choices: [{ id: "allow-once", label: "Allow once", keys: "1" }],
    at_ms: 1_000,
  };
  const hook = (hook_event: string, extra: object = {}) =>
    emit("terminal-status-update", {
      tab_session_id: "ask-1",
      status: hook_event === "PermissionRequest" ? "needs-permission" : "running",
      hook_event,
      ...extra,
    });
  const entry = () => useAgentStateStore.getState().askBySession["ask-1"];

  beforeEach(() => {
    useAgentStateStore.setState({
      bySession: {},
      activityBySession: {},
      exitBySession: {},
      askBySession: {},
    });
    useInboxSessionsStore.setState({ sessions: [row("ask-1", "running")] });
  });

  it("reaches the session's entry, and leaves it with the clearing hook and when", () => {
    renderHook(() => useTerminalStatusEvents());
    hook("UserPromptSubmit");
    hook("PermissionRequest", { ask });
    expect(entry()).toEqual({ ask });
    hook("PostToolUse");
    expect(entry()).toEqual({ cleared: { ask, by: "PostToolUse", atMs: expect.any(Number) } });
  });

  it("binds the CLI session a hook names, and holds an ask naming another", () => {
    renderHook(() => useTerminalStatusEvents());
    hook("UserPromptSubmit", { cli_session: "cli-a" });
    expect(entry()).toEqual({ cliSession: "cli-a" });
    hook("PermissionRequest", { ask, cli_session: "cli-b" });
    expect(entry()).toEqual({ ask, held: "other-session", askCli: "cli-b", cliSession: "cli-a" });
  });

  it("answers the open ask in its CLI when the person types there, not on a terminal report", () => {
    renderHook(() => useTerminalStatusEvents());
    hook("PermissionRequest", { ask });
    notePersonInput("ask-1", "\x1b[I");
    notePersonInput("ask-1", "\x1b[12;40R");
    expect(entry()?.ask).toEqual(ask);
    notePersonInput("other", "1");
    expect(entry()?.ask).toEqual(ask);
    notePersonInput("ask-1", "1");
    expect(entry()).toEqual({
      cleared: { ask, by: "input", atMs: expect.any(Number) },
    });
  });

  it("resolves the card from a reject's own answer event, which carries no hook or status", () => {
    renderHook(() => useTerminalStatusEvents());
    hook("PermissionRequest", { ask });
    const answered_by = {
      askId: "ask-run-1",
      askAtMs: ask.at_ms,
      by: "lead-b",
      choiceId: "deny",
      choiceLabel: "No, tell it what to do",
      atMs: 99,
    };
    const statusBefore = useViewerStore.getState().aiStatusBySession["ask-1"];
    emit("terminal-status-update", {
      tab_session_id: "ask-1",
      answered_by: { ...answered_by, askAtMs: 999 },
    });
    expect(entry(), "an answer to another ask").toEqual({ ask });
    emit("terminal-status-update", { tab_session_id: "ask-1", answered_by });
    expect(entry()).toEqual({
      cleared: {
        ask,
        by: "agent",
        atMs: expect.any(Number),
        agent: { by: "lead-b", choice: "No, tell it what to do" },
      },
    });
    expect(useViewerStore.getState().aiStatusBySession["ask-1"], "no status rides it").toBe(
      statusBefore,
    );
  });

  it("stops watching the person's input once unmounted", () => {
    const view = renderHook(() => useTerminalStatusEvents());
    hook("PermissionRequest", { ask });
    view.unmount();
    notePersonInput("ask-1", "1");
    expect(entry()?.ask).toEqual(ask);
  });

  it("drops an off-shape ask, and one on any other hook", () => {
    renderHook(() => useTerminalStatusEvents());
    hook("PermissionRequest", { ask: { ...ask, choices: "1" } });
    expect(entry()).toBeUndefined();
    hook("PreToolUse", { ask });
    expect(entry()).toBeUndefined();
  });

  describe("while the host's activity speaks for the session", () => {
    const activity = (revision: number, over: Partial<ActivitySnapshot> = {}) =>
      useAgentStateStore.getState().recordActivity(
        {
          session: "ask-1",
          identity: { hostBootId: "h", sessionIncarnation: "s", invocationId: "i" },
          revision,
          turnGeneration: 1,
          provider: "claude",
          state: "working",
          observed: true,
          limited: false,
          exit: null,
          asks: [],
          ...over,
        },
        0,
      );
    const record = () => useAgentStateStore.getState().bySession["ask-1"];
    const dot = () => useViewerStore.getState().aiStatusBySession["ask-1"];

    beforeEach(() => {
      renderHook(() => useTerminalStatusEvents());
      activity(1);
    });

    it("sets and clears the ask, though the update itself is not admitted", () => {
      const before = record();
      hook("PermissionRequest", { ask });
      expect(entry()).toEqual({ ask });
      expect(record()).toBe(before);
      expect(dot()).toBeUndefined();
      hook("PostToolUse");
      expect(entry()?.ask).toBeUndefined();
      expect(entry()?.cleared?.by).toBe("PostToolUse");
      expect(record()).toBe(before);
    });

    it("keeps the ask under an ask_user over it", () => {
      hook("PermissionRequest", { ask });
      emit("terminal-status-update", {
        tab_session_id: "ask-1",
        status: "needs-permission",
        source: "mcp",
        agent_signal: { kind: "ask-user" },
      });
      activity(2, { state: "needs-permission", reason: "question", asks: ["q1"] });
      expect(entry()).toEqual({ ask });
      hook("PostToolUse");
      expect(entry()?.ask).toBeUndefined();
    });

    it("ends the ask when the host reports the agent exited", () => {
      hook("PermissionRequest", { ask });
      activity(2, { exit: { code: 0, signal: null, requested: false } });
      expect(entry()?.ask).toBeUndefined();
      expect(entry()?.cleared?.by).toBe("exit");
    });

    it("ends the ask when its PTY exits", () => {
      hook("PermissionRequest", { ask });
      emit("pty-exit", { session_id: "ask-1", exit_code: 0 });
      expect(entry()?.cleared?.by).toBe("exit");
    });

    it("ends the ask when its session leaves the session list", () => {
      hook("PermissionRequest", { ask });
      act(() => useInboxSessionsStore.setState({ sessions: [] }));
      expect(entry()?.ask).toBeUndefined();
      expect(entry()?.cleared?.by).toBe("exit");
    });
  });
});
