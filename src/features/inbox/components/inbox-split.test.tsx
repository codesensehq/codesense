// SPDX-License-Identifier: MIT
import { useAgentStateStore } from "@/shared/stores/agent-state-store";
import { AGENT_RUNTIMES, REMOTE_LAUNCH_CLIS } from "@/shared/lib/agent-runtimes";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen } from "@/test-utils";
import {
  closeAgentInboxRail,
  markOpenedAsAgent,
  openAgentInboxRail,
  showAgentChat,
  showAgentCli,
  useAgentInboxRailStore,
} from "@/features/viewer/stores/agent-inbox-rail-store";

vi.mock("./chat-overlay", () => ({
  ChatOverlay: (p: {
    sessionId: string;
    style: React.CSSProperties;
    size: { width: number; height: number };
    slot?: React.ReactNode;
    composerClosed?: React.ReactNode;
  }) => {
    const [selected, setSelected] = useState(false);
    return (
      <aside
        data-testid="chat-overlay"
        data-session-id={p.sessionId}
        data-size={`${p.size.width}x${p.size.height}`}
        style={p.style}
      >
        {p.slot}
        <button onClick={() => setSelected(true)}>
          {selected ? "Selected conversation" : "Select conversation"}
        </button>
        {p.composerClosed}
      </aside>
    );
  },
}));

const fresh = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("@/features/viewer/lib/agent-tile-actions", async (orig) => ({
  ...(await orig<typeof import("@/features/viewer/lib/agent-tile-actions")>()),
  freshAgentSession: () => fresh.start,
}));
vi.mock("@/shared/stores/viewer-store", async (orig) => ({
  ...(await orig<typeof import("@/shared/stores/viewer-store")>()),
  selectSessionHome: () => ({ teamKey: "o:t", workspaceId: "w" }),
}));

import { InboxSplit } from "./inbox-split";

const mounts = vi.fn();
function Terminal() {
  useEffect(() => {
    mounts();
  }, []);
  return <div data-testid="terminal" />;
}

const TAB = { id: "tab-1", sessionId: "sess-1" };

beforeEach(() => {
  useAgentStateStore.setState({
    bySession: {},
    activityBySession: {},
    exitBySession: {},
    processAgentBySession: { "sess-1": "codex" },
  });
  mounts.mockClear();
  useAgentInboxRailStore.setState({ bySession: {}, pending: {} });
});

describe("InboxSplit", () => {
  it("in a tile, shows the chat the tile's view says, its session's chat state aside", async () => {
    const { rerender } = render(
      <InboxSplit tab={TAB} teamKey="o:t" shown>
        <Terminal />
      </InboxSplit>,
    );
    const rail = await screen.findByTestId("chat-overlay");
    expect(rail).toBeVisible();
    expect(useAgentInboxRailStore.getState().bySession[TAB.sessionId]).toBeUndefined();
    rerender(
      <InboxSplit tab={TAB} teamKey="o:t" shown={false}>
        <Terminal />
      </InboxSplit>,
    );
    expect(rail).not.toBeVisible();
    // The terminal under it was never re-created.
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it("draws a card's slot in the chat body", async () => {
    render(
      <InboxSplit tab={TAB} teamKey="o:t" shown chatSlot={<div data-testid="card" />}>
        <Terminal />
      </InboxSplit>,
    );
    const rail = await screen.findByTestId("chat-overlay");
    expect(rail).toContainElement(screen.getByTestId("card"));
  });

  it("stays shown through a re-read without remounting the selected conversation", async () => {
    const snapshot = (revision: number) => ({
      session: TAB.sessionId,
      identity: {
        hostBootId: "split-host",
        sessionIncarnation: "split-shell",
        invocationId: "split-agent",
      },
      revision,
      turnGeneration: 0,
      provider: "codex" as const,
      state: "idle" as const,
      observed: true,
      limited: false,
      exit: null,
      asks: [],
    });
    act(() => useAgentStateStore.getState().recordActivity(snapshot(1), 0));
    render(
      <div data-surface="terminal">
        <InboxSplit tab={TAB} teamKey="o:t">
          <Terminal />
        </InboxSplit>
      </div>,
    );
    act(() => openAgentInboxRail(TAB.sessionId));
    const rail = await screen.findByTestId("chat-overlay");
    expect(rail.closest("[data-surface]")).toHaveAttribute("data-surface", "canvas");
    expect(screen.getByTestId("terminal").closest("[data-surface]")).toHaveAttribute(
      "data-surface",
      "terminal",
    );
    fireEvent.click(screen.getByText("Select conversation"));
    act(() => useAgentStateStore.getState().activityUnavailable([TAB.sessionId], "recovering"));
    expect(screen.getByTestId("chat-overlay")).toBe(rail);
    expect(rail).toBeVisible();
    expect(screen.getByText("Selected conversation")).toBeVisible();
    act(() => useAgentStateStore.getState().recordActivity(snapshot(2), 0));
    expect(screen.getByTestId("chat-overlay")).toBe(rail);
    expect(rail).toBeVisible();
    expect(screen.getByText("Selected conversation")).toBeVisible();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it("closes on a real provider exit and only reopens after a relaunch", async () => {
    render(
      <InboxSplit tab={TAB} teamKey="o:t">
        <Terminal />
      </InboxSplit>,
    );
    act(() => openAgentInboxRail(TAB.sessionId));
    await screen.findByTestId("chat-overlay");
    act(() => {
      useAgentStateStore.getState().setProcessAgent(TAB.sessionId, null);
      useAgentStateStore.getState().recordSignal(TAB.sessionId, {
        tier: 1,
        signal: { kind: "claude-hook", event: "SessionEnd" },
      });
    });
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
    expect(useAgentInboxRailStore.getState().bySession[TAB.sessionId]).toBeUndefined();
    act(() => openAgentInboxRail(TAB.sessionId));
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
    act(() => {
      useAgentStateStore.getState().setProcessAgent(TAB.sessionId, "codex");
      openAgentInboxRail(TAB.sessionId);
    });
    await screen.findByTestId("chat-overlay");
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it("shows an ended agent's chat, its history, when asked for it over the ended CLI", async () => {
    useAgentStateStore.setState({ processAgentBySession: {} });
    render(
      <InboxSplit tab={TAB} teamKey="o:t">
        <Terminal />
      </InboxSplit>,
    );
    act(() => showAgentChat(TAB.sessionId, "keep"));
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
    act(() => showAgentChat(TAB.sessionId, "keep", { ended: true }));
    expect(await screen.findByTestId("chat-overlay")).toBeVisible();
    expect(screen.getByTestId("terminal").parentElement).toHaveAttribute("inert");
    act(() => showAgentCli(TAB.sessionId, "keep"));
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
    expect(screen.getByTestId("terminal").parentElement).not.toHaveAttribute("inert");
  });

  it("offers Start a fresh session in an ended agent's chat, and none while the agent runs", async () => {
    render(
      <InboxSplit tab={TAB} teamKey="o:t">
        <Terminal />
      </InboxSplit>,
    );
    act(() => openAgentInboxRail(TAB.sessionId));
    await screen.findByTestId("chat-overlay");
    expect(screen.queryByText("Start a fresh session")).toBeNull();
    expect(screen.queryByTestId("agent-composer-ended")).toBeNull();

    act(() => useAgentStateStore.setState({ processAgentBySession: {} }));
    act(() => showAgentChat(TAB.sessionId, "keep", { ended: true }));
    expect(await screen.findByTestId("agent-composer-ended")).toHaveTextContent("ended.");
    fireEvent.click(screen.getByRole("button", { name: "Start a fresh session" }));
    expect(fresh.start).toHaveBeenCalledTimes(1);
  });

  it.each(AGENT_RUNTIMES)(
    "opens the %s chat on its tab without remounting the terminal, and hides it on close",
    async (cli) => {
      useAgentStateStore.getState().setProcessAgent(TAB.sessionId, cli);
      render(
        <InboxSplit tab={TAB} teamKey="o:t">
          <Terminal />
        </InboxSplit>,
      );
      expect(screen.queryByTestId("chat-overlay")).toBeNull();
      act(() => openAgentInboxRail("sess-1"));
      const rail = await screen.findByTestId("chat-overlay");
      expect(rail).toBeVisible();
      expect(rail).toHaveAttribute("data-session-id", "sess-1");
      act(() => closeAgentInboxRail("sess-1"));
      // Closed, the chat stays mounted out of sight, so showing it again is instant.
      expect(screen.getByTestId("chat-overlay")).toBe(rail);
      expect(rail).not.toBeVisible();
      expect(mounts).toHaveBeenCalledTimes(1);
    },
  );

  it.each(REMOTE_LAUNCH_CLIS)(
    "opens a remote %s session's chat on its tab, known from its host's activity",
    async (cli) => {
      // No process on this Mac: a remote tab's agent is known from its host's activity snapshot.
      useAgentStateStore.setState({ processAgentBySession: {} });
      useAgentStateStore.getState().recordActivity(
        {
          session: TAB.sessionId,
          identity: { hostBootId: "box", sessionIncarnation: "shell", invocationId: "agent" },
          revision: 1,
          turnGeneration: 0,
          provider: cli as never,
          state: "idle",
          observed: true,
          limited: false,
          exit: null,
          asks: [],
        },
        0,
      );
      render(
        <InboxSplit tab={TAB} teamKey="o:t">
          <Terminal />
        </InboxSplit>,
      );
      act(() => openAgentInboxRail(TAB.sessionId));
      const rail = await screen.findByTestId("chat-overlay");
      expect(rail).toBeVisible();
      expect(rail).toHaveAttribute("data-session-id", TAB.sessionId);
      expect(mounts).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    [900, 600],
    [250, 250],
    [1200, 700],
  ])("covers the whole tab at %i × %i", async (width, height) => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private cb: ResizeObserverCallback) {}
        observe() {
          this.cb([{ contentRect: { width, height } } as ResizeObserverEntry], this as never);
        }
        disconnect() {}
      },
    );
    try {
      act(() => openAgentInboxRail("sess-1"));
      render(
        <InboxSplit tab={TAB} teamKey="o:t">
          <Terminal />
        </InboxSplit>,
      );
      const chat = await screen.findByTestId("chat-overlay");
      expect(chat).toHaveAttribute("data-size", `${width}x${height}`);
      expect(chat.style.position).toBe("absolute");
      expect(chat.style.width).toBe("");
      expect(screen.getByTestId("terminal").parentElement).toHaveAttribute("inert");
      expect(mounts).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a shown chat mounted while its pane is hidden, and shows it again without a remount", async () => {
    const at = (visible: boolean) => (
      <InboxSplit tab={TAB} teamKey="o:t" visible={visible}>
        <Terminal />
      </InboxSplit>
    );
    const view = render(at(true));
    act(() => openAgentInboxRail(TAB.sessionId));
    const rail = await screen.findByTestId("chat-overlay");
    fireEvent.click(screen.getByText("Select conversation"));

    view.rerender(at(false));
    // Out of sight, with its state, not gone.
    expect(screen.getByTestId("chat-overlay")).toBe(rail);
    expect(rail).not.toBeVisible();

    view.rerender(at(true));
    expect(screen.getByTestId("chat-overlay")).toBe(rail);
    expect(rail).toBeVisible();
    expect(screen.getByText("Selected conversation")).toBeVisible();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  it("mounts no chat for a pane never shown, and lets a hidden chat go once its CLI exits", async () => {
    const at = (visible: boolean) => (
      <InboxSplit tab={TAB} teamKey="o:t" visible={visible}>
        <Terminal />
      </InboxSplit>
    );
    const view = render(at(false));
    act(() => openAgentInboxRail(TAB.sessionId));
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
    view.rerender(at(true));
    await screen.findByTestId("chat-overlay");
    view.rerender(at(false));
    act(() => closeAgentInboxRail(TAB.sessionId));
    act(() => useAgentStateStore.setState({ processAgentBySession: {} }));
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
  });

  it("takes the covered terminal's keys while the chat covers the tab, and gives them back", async () => {
    render(
      <InboxSplit tab={TAB} teamKey="o:t">
        <Terminal />
      </InboxSplit>,
    );
    const terminal = screen.getByTestId("terminal").parentElement!;
    expect(terminal).not.toHaveAttribute("inert");
    act(() => openAgentInboxRail("sess-1"));
    await screen.findByTestId("chat-overlay");
    expect(terminal).toHaveAttribute("inert");
    act(() => closeAgentInboxRail("sess-1"));
    expect(terminal).not.toHaveAttribute("inert");
  });

  it("a tab launched as an agent opens on its chat once the agent runs", async () => {
    useAgentStateStore.setState({ processAgentBySession: {} });
    render(
      <InboxSplit tab={TAB} teamKey="o:t">
        <Terminal />
      </InboxSplit>,
    );
    act(() => markOpenedAsAgent("sess-1"));
    expect(screen.queryByTestId("chat-overlay")).toBeNull();
    act(() => useAgentStateStore.getState().setProcessAgent("sess-1", "codex"));
    expect(await screen.findByTestId("chat-overlay")).toBeVisible();
    expect(mounts).toHaveBeenCalledTimes(1);
  });

  describe("a CLI started by hand in the tab", () => {
    const hooked = (cli: string | null, state: "working" | "idle" | "done") =>
      useAgentStateStore.setState((s) => ({
        bySession: { ...s.bySession, [TAB.sessionId]: { t1: null, t2: null, state, agent: cli } },
      }));

    it.each(AGENT_RUNTIMES)(
      "%s covers the tab with its chat at its first idle, without remounting the terminal",
      async (cli) => {
        useAgentStateStore.setState({ processAgentBySession: {} });
        render(
          <InboxSplit tab={TAB} teamKey="o:t">
            <Terminal />
          </InboxSplit>,
        );
        act(() => hooked(cli, "working"));
        expect(screen.queryByTestId("chat-overlay")).toBeNull();
        act(() => hooked(cli, "idle"));
        expect(await screen.findByTestId("chat-overlay")).toBeVisible();
        expect(screen.getByTestId("terminal").parentElement).toHaveAttribute("inert");
        // The cover asks nothing of the composer: it never takes the keyboard.
        expect(useAgentInboxRailStore.getState().bySession[TAB.sessionId]?.composeRequest).toBe(0);
        expect(mounts).toHaveBeenCalledTimes(1);
      },
    );

    it.each(AGENT_RUNTIMES)("%s seen only in the process tree stays on the CLI", (cli) => {
      useAgentStateStore.getState().setProcessAgent(TAB.sessionId, cli);
      render(
        <InboxSplit tab={TAB} teamKey="o:t">
          <Terminal />
        </InboxSplit>,
      );
      expect(screen.queryByTestId("chat-overlay")).toBeNull();
      expect(screen.getByTestId("terminal").parentElement).not.toHaveAttribute("inert");
    });

    it("leaves a plain shell once the CLI exits, even with the flip to the CLI held", async () => {
      useAgentStateStore.setState({ processAgentBySession: {} });
      render(
        <InboxSplit tab={TAB} teamKey="o:t">
          <Terminal />
        </InboxSplit>,
      );
      act(() => hooked("claude", "idle"));
      await screen.findByTestId("chat-overlay");
      act(() => closeAgentInboxRail(TAB.sessionId));
      act(() => hooked(null, "done"));
      expect(useAgentInboxRailStore.getState().bySession[TAB.sessionId]?.shown).toBe(false);
      expect(screen.queryByTestId("chat-overlay")).toBeNull();
      expect(screen.getByTestId("terminal").parentElement).not.toHaveAttribute("inert");
      act(() => hooked("claude", "idle"));
      expect(screen.getByTestId("chat-overlay")).not.toBeVisible();
      expect(mounts).toHaveBeenCalledTimes(1);
    });
  });
});
