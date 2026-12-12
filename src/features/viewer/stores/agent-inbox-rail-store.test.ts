// SPDX-License-Identifier: MIT
import { AGENT_RUNTIMES } from "@/shared/lib/agent-runtimes";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { beforeEach, describe, expect, it } from "vitest";

import {
  closeAgentInboxRail,
  closeAgentInboxRailToTerminal,
  clearOpenedAsAgent,
  flipAgentView,
  forgetAgentInboxRail,
  markOpenedAsAgent,
  openAgentInboxRail,
  showAgentChat,
  showAgentCli,
  useAgentInboxRailStore,
} from "./agent-inbox-rail-store";

const SID = "sid-triage";

beforeEach(() => {
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sid-triage": "codex", "sid-a": "codex", "sid-b": "codex" },
  });
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
});

describe("agent inbox rail store", () => {
  it("closes an exited agent's rail even while its pane is unmounted", () => {
    useAgentStateStore.getState().setProcessAgent(SID, "claude");
    openAgentInboxRail(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBeDefined();
    useAgentStateStore
      .getState()
      .recordSignal(SID, { tier: 1, signal: { kind: "claude-hook", event: "SessionEnd" } });
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBeUndefined();
  });

  it("keeps a shown chat through a re-read that lands with no agent, until the process exits", () => {
    const snapshot = (revision: number, observed: boolean) => ({
      session: SID,
      identity: { hostBootId: "host", sessionIncarnation: "shell", invocationId: "agent" },
      revision,
      turnGeneration: 0,
      provider: "codex" as const,
      state: observed ? ("idle" as const) : ("done" as const),
      observed,
      limited: false,
      exit: null,
      asks: [],
    });
    const store = useAgentStateStore.getState();
    store.setProcessAgent(SID, null);
    store.recordActivity(snapshot(1, true), 0);
    openAgentInboxRail(SID);
    const open = useAgentInboxRailStore.getState().bySession[SID];
    expect(open).toBeDefined();
    store.activityUnavailable([SID], "recovering");
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBe(open);
    store.recordActivity(snapshot(2, false), 0);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBe(open);
    store.recordPtyExit(SID, { code: 0, signal: null, requested: false });
    expect(useAgentInboxRailStore.getState().bySession[SID]).toBeUndefined();
  });

  it("open adds a shown entry with composeRequest 0", () => {
    openAgentInboxRail(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toEqual({
      composeRequest: 0,
      shown: true,
    });
  });

  it("open with compose bumps composeRequest each call", () => {
    openAgentInboxRail(SID, { compose: true });
    openAgentInboxRail(SID, { compose: true });
    expect(useAgentInboxRailStore.getState().bySession[SID]?.composeRequest).toBe(2);
  });

  it("plain re-open of an entry is a no-op (identity preserved)", () => {
    openAgentInboxRail(SID);
    const before = useAgentInboxRailStore.getState().bySession[SID];
    openAgentInboxRail(SID);
    const after = useAgentInboxRailStore.getState().bySession[SID];
    expect(after).toBe(before);
  });

  it("close keeps the entry and hides the chat", () => {
    openAgentInboxRail(SID, { compose: true });
    closeAgentInboxRail(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toEqual({
      composeRequest: 1,
      shown: false,
    });
  });

  it("open shows a hidden chat again, even with no new compose request", () => {
    openAgentInboxRail(SID);
    closeAgentInboxRail(SID);
    showAgentChat(SID, "keep");
    expect(useAgentInboxRailStore.getState().bySession[SID]).toEqual({
      composeRequest: 0,
      shown: true,
    });
  });

  it("the group chat shortcut shows a hidden chat", () => {
    openAgentInboxRail(SID);
    closeAgentInboxRail(SID);
    useAgentInboxRailStore.getState().openGroup(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toMatchObject({
      shown: true,
      groupRequest: 1,
    });
  });

  it("asked on a shown chat the group request flips it back, unless asked to show the room", () => {
    openAgentInboxRail(SID);
    useAgentInboxRailStore.getState().openGroup(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]?.groupOpens).toBe(false);
    useAgentInboxRailStore.getState().openGroup(SID, { show: true });
    expect(useAgentInboxRailStore.getState().bySession[SID]).toMatchObject({
      groupRequest: 2,
      groupOpens: true,
    });
  });

  it("the flip hides a shown chat and shows a hidden one, asking for the composer", () => {
    flipAgentView(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toEqual({
      composeRequest: 1,
      shown: true,
    });
    flipAgentView(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toEqual({
      composeRequest: 1,
      shown: false,
    });
    flipAgentView(SID);
    expect(useAgentInboxRailStore.getState().bySession[SID]).toEqual({
      composeRequest: 2,
      shown: true,
    });
  });

  it("each session is isolated", () => {
    openAgentInboxRail("sid-a", { compose: true });
    openAgentInboxRail("sid-b");
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]).toEqual({
      composeRequest: 1,
      shown: true,
    });
    expect(useAgentInboxRailStore.getState().bySession["sid-b"]).toEqual({
      composeRequest: 0,
      shown: true,
    });
    closeAgentInboxRail("sid-a");
    expect(useAgentInboxRailStore.getState().bySession["sid-a"]?.shown).toBe(false);
    expect(useAgentInboxRailStore.getState().bySession["sid-b"]).toEqual({
      composeRequest: 0,
      shown: true,
    });
  });

  it("hides the chat, then focuses the pane's terminal once the chat has gone", async () => {
    openAgentInboxRail(SID);
    const pane = document.createElement("div");
    pane.innerHTML = '<div class="xterm"><textarea data-testid="term"></textarea></div>';
    document.body.appendChild(pane);
    closeAgentInboxRailToTerminal(SID, pane);
    expect(useAgentInboxRailStore.getState().bySession[SID]?.shown).toBe(false);
    // A covered terminal is inert until then: focus waits for the next frame.
    expect(document.activeElement).not.toBe(pane.querySelector("textarea"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(pane.querySelector("textarea"));
    pane.remove();
  });

  it("hides the chat and leaves focus alone when there is no pane to hand it to", () => {
    openAgentInboxRail(SID);
    expect(() => closeAgentInboxRailToTerminal(SID, null)).not.toThrow();
    expect(useAgentInboxRailStore.getState().bySession[SID]?.shown).toBe(false);
  });
});

describe("opened as an agent", () => {
  const NEW = "sid-new";
  const open = () => useAgentInboxRailStore.getState().bySession[NEW];
  const becomeAgent = () => useAgentStateStore.getState().setProcessAgent(NEW, "claude");
  const exit = () =>
    useAgentStateStore.getState().recordPtyExit(NEW, { code: 1, signal: null, requested: false });

  it("opens the chat at once when the launched agent already runs", () => {
    becomeAgent();
    markOpenedAsAgent(NEW);
    expect(open()).toEqual({ composeRequest: 0, shown: true });
  });

  it("waits for the agent to become eligible, then covers", () => {
    markOpenedAsAgent(NEW);
    expect(open()).toBeUndefined();
    becomeAgent();
    expect(open()).toEqual({ composeRequest: 0, shown: true });
    expect(useAgentInboxRailStore.getState().pending[NEW]).toBeUndefined();
  });

  it("a failed launch clears the mark, so a CLI started later by hand stays uncovered", () => {
    markOpenedAsAgent(NEW);
    clearOpenedAsAgent(NEW);
    becomeAgent();
    expect(open()).toBeUndefined();
  });

  it("a process that exits before the agent is eligible clears the mark", () => {
    markOpenedAsAgent(NEW);
    exit();
    expect(useAgentInboxRailStore.getState().pending[NEW]).toBeUndefined();
    useAgentStateStore.setState({ exitBySession: {} });
    becomeAgent();
    expect(open()).toBeUndefined();
  });

  it("the person's closed choice holds, even while the mark is still pending", () => {
    markOpenedAsAgent(NEW);
    closeAgentInboxRail(NEW);
    becomeAgent();
    expect(open()).toEqual({ composeRequest: 0, shown: false });
  });

  it("the person's closed choice holds once the chat has covered the tab", () => {
    markOpenedAsAgent(NEW);
    becomeAgent();
    closeAgentInboxRail(NEW);
    becomeAgent();
    markOpenedAsAgent(NEW);
    expect(open()).toEqual({ composeRequest: 0, shown: false });
  });

  it("an agent that ends is forgotten, and a restart in the tab opens on the CLI", () => {
    markOpenedAsAgent(NEW);
    becomeAgent();
    expect(open()).toBeDefined();
    exit();
    expect(open()).toBeUndefined();
    useAgentStateStore.setState({ exitBySession: {} });
    becomeAgent();
    expect(open()).toBeUndefined();
  });

  it("an ended agent's chat shows only when asked for its history, and holds until a new CLI", () => {
    markOpenedAsAgent(NEW);
    becomeAgent();
    exit();
    expect(open()).toBeUndefined();
    showAgentChat(NEW, "keep");
    expect(open()).toBeUndefined();
    showAgentChat(NEW, "keep", { ended: true });
    expect(open()).toEqual({ composeRequest: 0, shown: true, ended: true });
    // Agent-state news about the ended session leaves it shown.
    useAgentStateStore.getState().recordPtyExit(NEW, { code: 0, signal: null, requested: false });
    expect(open()).toEqual({ composeRequest: 0, shown: true, ended: true });
    useAgentStateStore.setState({ exitBySession: {} });
    becomeAgent();
    expect(open()).toBeUndefined();
  });

  it("a flip to the CLI on an ended agent's chat is the person's choice, held as any other", () => {
    showAgentChat(NEW, "keep", { ended: true });
    showAgentCli(NEW, "keep");
    expect(open()).toEqual({ composeRequest: 0, shown: false });
  });

  it("forget drops the open entry and a pending mark", () => {
    markOpenedAsAgent(NEW);
    forgetAgentInboxRail(NEW);
    becomeAgent();
    expect(open()).toBeUndefined();
    openAgentInboxRail(NEW);
    forgetAgentInboxRail(NEW);
    expect(open()).toBeUndefined();
  });

  it("a hand-started agent gets no mark and so no cover", () => {
    becomeAgent();
    expect(open()).toBeUndefined();
  });
});

describe("a CLI started by hand", () => {
  const HAND = "sid-hand";
  const entry = () => useAgentInboxRailStore.getState().bySession[HAND];
  /** The CLI's hooks or signals say it runs, in `state`. */
  const hooked = (cli: string, state: "working" | "thinking" | "idle") =>
    useAgentStateStore.setState((s) => ({
      bySession: { ...s.bySession, [HAND]: { t1: null, t2: null, state, agent: cli } },
    }));
  /** The CLI ends; the tab's shell stays. */
  const cliExits = () =>
    useAgentStateStore.setState((s) => ({
      bySession: { ...s.bySession, [HAND]: { t1: null, t2: null, state: "done", agent: null } },
      processAgentBySession: {},
    }));

  beforeEach(() => useAgentStateStore.setState({ launchBySession: {} }));

  it.each(AGENT_RUNTIMES)("%s is covered at its first idle, and not before", (cli) => {
    hooked(cli, "working");
    expect(entry()).toBeUndefined();
    hooked(cli, "idle");
    expect(entry()).toEqual({ composeRequest: 0, shown: true });
  });

  it.each(AGENT_RUNTIMES)("%s seen only in the process tree keeps the CLI", (cli) => {
    useAgentStateStore.getState().setProcessAgent(HAND, cli);
    expect(entry()).toBeUndefined();
    expect(useAgentInboxRailStore.getState().pending[HAND]).toBeUndefined();
  });

  it.each(AGENT_RUNTIMES)(
    "a remote %s, known from its host's activity, is covered at its first idle",
    (cli) => {
      const snapshot = (state: "working" | "idle", revision: number) =>
        useAgentStateStore.getState().recordActivity(
          {
            session: HAND,
            identity: { hostBootId: "box", sessionIncarnation: "shell", invocationId: "cli" },
            revision,
            turnGeneration: 0,
            provider: cli as never,
            state,
            observed: true,
            limited: false,
            exit: null,
            asks: [],
          },
          0,
        );
      snapshot("working", 1);
      expect(entry()).toBeUndefined();
      snapshot("idle", 2);
      expect(entry()).toEqual({ composeRequest: 0, shown: true });
    },
  );

  it("a launched agent is not one: its tab's launch decides", () => {
    useAgentStateStore.getState().recordLaunch(HAND, { line: "claude", agent: "claude" } as never);
    hooked("claude", "idle");
    expect(entry()).toBeUndefined();
  });

  it("an exit drops a shown chat, so the next CLI waits for its own Ready", () => {
    hooked("claude", "idle");
    cliExits();
    expect(entry()).toBeUndefined();
    hooked("codex", "working");
    expect(entry()).toBeUndefined();
    hooked("codex", "idle");
    expect(entry()).toEqual({ composeRequest: 0, shown: true });
  });

  it("the person's flip to the CLI holds through an exit and a second CLI, until the tab goes", () => {
    hooked("claude", "idle");
    closeAgentInboxRail(HAND);
    cliExits();
    expect(entry()).toEqual({ composeRequest: 0, shown: false });
    hooked("claude", "working");
    hooked("claude", "idle");
    expect(entry()).toEqual({ composeRequest: 0, shown: false });
    forgetAgentInboxRail(HAND);
    expect(entry()).toBeUndefined();
    hooked("claude", "thinking");
    hooked("claude", "idle");
    expect(entry()).toEqual({ composeRequest: 0, shown: true });
  });

  it("a flip to the CLI before Ready is the person's choice too", () => {
    hooked("claude", "working");
    closeAgentInboxRail(HAND);
    expect(entry()).toEqual({ composeRequest: 0, shown: false });
    hooked("claude", "idle");
    expect(entry()?.shown).toBe(false);
  });

  it("closing a launched tab's chat before its agent runs keeps that choice as a hidden entry", () => {
    markOpenedAsAgent(HAND);
    closeAgentInboxRail(HAND);
    expect(entry()).toEqual({ composeRequest: 0, shown: false });
    expect(useAgentInboxRailStore.getState().pending[HAND]).toBeUndefined();
  });

  it("choosing the CLI it already shows before Ready hands the keyboard to its terminal", async () => {
    hooked("claude", "working");
    // No chat is mounted yet: the tab's split is all there is.
    const split = document.createElement("div");
    split.className = "ibx-split";
    split.setAttribute("data-session-id", HAND);
    split.innerHTML = '<div class="xterm"><textarea data-testid="term"></textarea></div>';
    const other = document.createElement("button");
    document.body.append(split, other);
    other.focus();
    showAgentCli(HAND, "focus");
    expect(entry()).toEqual({ composeRequest: 0, shown: false });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(split.querySelector("textarea"));
    split.remove();
    other.remove();
  });

  it("a plain shell gets nothing, and closing it records nothing", () => {
    useAgentStateStore.getState().setProcessAgent(HAND, null);
    closeAgentInboxRail(HAND);
    expect(entry()).toBeUndefined();
  });
});
