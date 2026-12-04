// SPDX-License-Identifier: MIT
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InboxMessageRow, InboxTeam } from "@/tauri/commands";

// ── The IPC: each team's inbox read is answered from `inboxes`; every command is recorded ──
const ipc = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: [] as { event: string; scope: string; handler: () => void }[],
}));
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke: ipc.invoke,
}));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: (event: string, scope: string, handler: () => void) => {
    ipc.listeners.push({ event, scope, handler });
    return Promise.resolve(() => {});
  },
}));

// ── The OS boundary: the Tauri notification plugin and window, and the Inbox reveal ──
const reveal = vi.hoisted(() => ({ revealSlot: vi.fn() }));
vi.mock("@/features/shell/slots/reveal-slot", () => ({ revealSlot: reveal.revealSlot }));
const tiles = vi.hoisted(() => ({ open: vi.fn((_scope: string, _key: string) => true) }));
vi.mock("@/features/viewer/lib/tile-key-actions", async (original) => ({
  ...(await original<typeof import("@/features/viewer/lib/tile-key-actions")>()),
  openKeyInTiles: tiles.open,
}));
vi.mock("@tauri-apps/plugin-notification", async () =>
  (await import("@/test/attention-os-fake")).notificationPluginMock(),
);
vi.mock("@tauri-apps/api/window", async () =>
  (await import("@/test/attention-os-fake")).windowMock(),
);

import {
  osFake as os,
  resetOsFake,
  sentNotifications,
  setFocused,
  titles,
} from "@/test/attention-os-fake";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  BURST_MS,
  COOLDOWN_MS,
  LAND_WINDOW_MS,
  startAttentionAlerts,
} from "@/features/viewer/lib/attention-alerts-controller";
import { selectNewNeedsYou, useNeedsYouNotifications } from "./use-needs-you-notifications";

describe("selectNewNeedsYou (the de-dup core)", () => {
  const rows = (...ids: number[]) => ids.map((id) => ({ id }));

  it("returns only ids not already seen and rebuilds the seen-set from current rows", () => {
    const first = selectNewNeedsYou(new Set(), rows(1, 2));
    expect(first.newRows.map((r) => r.id)).toEqual([1, 2]);
    expect([...first.nextSeen].sort()).toEqual([1, 2]);

    // Re-deliver the same rows → nothing new (idempotent on id).
    const again = selectNewNeedsYou(first.nextSeen, rows(1, 2));
    expect(again.newRows).toEqual([]);

    // A new id arrives → only it is new.
    const third = selectNewNeedsYou(again.nextSeen, rows(1, 2, 3));
    expect(third.newRows.map((r) => r.id)).toEqual([3]);
  });

  it("forgets a resolved id so its later return re-notifies", () => {
    const gone = selectNewNeedsYou(new Set([1]), rows());
    expect(gone.nextSeen.has(1)).toBe(false);
    const back = selectNewNeedsYou(gone.nextSeen, rows(1));
    expect(back.newRows.map((r) => r.id)).toEqual([1]);
  });
});

/** A message to the person. */
function mail(id: number, over: Partial<InboxMessageRow> = {}): InboxMessageRow {
  return {
    conversation: `conv-${id}`,
    messageId: id,
    from: `agent-${id}`,
    fromName: "Lead",
    to: "human",
    toName: "You",
    text: `Message ${id}`,
    createdAtMs: id,
    inReplyTo: null,
    inReplyToTeam: null,
    toHuman: true,
    unread: true,
    summary: `summary ${id}`,
    kind: "needs-you",
    ...over,
  };
}

/**
 * Seam: the person's inbox → the notifier → the app's one "needs you" stream (real
 * controller) → the notification plugin, and the notification's return → the Inbox.
 */
describe("useNeedsYouNotifications: needs-you mail through the one needs-you stream", () => {
  /** Each team's inbox, by team name. Team `a` is the default. */
  let inboxes: Record<string, InboxMessageRow[]> = {};
  /** The teams whose next read fails. */
  let failOnce = new Set<string>();
  /** While set, every read waits for it. */
  let gate: Promise<void> | null = null;
  let stop: () => void = () => {};
  const reads = () => ipc.invoke.mock.calls.filter((c) => c[0] === "agent_read_inbox").length;

  /** Team `team`'s inbox becomes `rows` and the notifier hears the change. */
  const arrive = async (rows: InboxMessageRow[], team = "a") => {
    inboxes = { ...inboxes, [team]: rows };
    await act(async () => {
      for (const l of ipc.listeners) l.handler();
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  const mount = async () => {
    renderHook(() => useNeedsYouNotifications());
    await act(() => vi.advanceTimersByTimeAsync(0));
  };
  const setTeams = (...names: string[]) =>
    useOrgStore.setState({
      activeOrgSlug: "acme",
      activeTeamName: names[0],
      orgs: [{ slug: "acme", teams: names.map((name) => ({ name })) }] as ReturnType<
        typeof useOrgStore.getState
      >["orgs"],
    });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    inboxes = {};
    failOnce = new Set();
    gate = null;
    ipc.listeners = [];
    ipc.invoke.mockReset().mockImplementation(async (cmd: string, args?: { team: InboxTeam }) => {
      if (cmd !== "agent_read_inbox" || !args) return undefined;
      const team = args.team.team;
      // A read answers with the inbox as it was when the read started.
      const messages = inboxes[team] ?? [];
      if (gate) await gate;
      if (failOnce.delete(team)) throw new Error("not readable now");
      return { conversations: [], hasMore: false, messages, humanUnread: 0 };
    });
    resetOsFake();
    reveal.revealSlot.mockReset();
    setTeams("a");
    useViewerStore.setState((s) => ({
      settings: { ...s.settings, osNotifications: undefined, needsYouMailNotifications: undefined },
    }));
    stop = startAttentionAlerts();
    await vi.advanceTimersByTimeAsync(0);
  });
  afterEach(() => {
    stop();
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("re-reads on every inbox change, in main only (one window notifies)", async () => {
    await mount();
    expect(ipc.listeners.map(({ event, scope }) => ({ event, scope }))).toEqual([
      { event: "agent-inbox-changed", scope: "main-only" },
    ]);
  });

  it("does NOT notify for mail already unread at launch (the baseline)", async () => {
    inboxes = { a: [mail(1), mail(2)] };
    setFocused(false);
    await mount();
    await arrive([mail(1), mail(2)]);
    await vi.advanceTimersByTimeAsync(BURST_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("one notification per new needs-you message while unfocused, never twice", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(7, { fromName: "Planner", summary: "Pick a plan" })]);
    await arrive([mail(7, { fromName: "Planner", summary: "Pick a plan" })]);
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS * 2);
    expect(sentNotifications()).toEqual([{ title: "Planner", body: "Pick a plan" }]);
  });

  it("with no sender name or summary: 'An agent' and the first line, trimmed", async () => {
    await mount();
    setFocused(false);
    await arrive([
      mail(8, { fromName: "  ", summary: null, text: "\n  Approve the deploy?  \nmore" }),
    ]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(sentNotifications()).toEqual([{ title: "An agent", body: "Approve the deploy?" }]);
  });

  it.each<[string, Partial<InboxMessageRow>]>([
    ["an update", { kind: "update" }],
    ["a read message", { unread: false }],
    ["an archived message", { archivedAtMs: 5 }],
    ["mail not to the person", { toHuman: false }],
  ])("%s does not notify", async (_label, over) => {
    await mount();
    setFocused(false);
    await arrive([mail(9, over)]);
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("a burst in one read is one notification: N messages need you", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(1), mail(2)]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(sentNotifications()).toEqual([
      { title: "2 messages need you", body: "Lead: summary 1\nLead: summary 2" },
    ]);
  });

  it("shares the throttle: what arrives during the cooldown is summarised once it ends", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(1)]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    await arrive([mail(1), mail(2)]);
    await arrive([mail(1), mail(2), mail(3)]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(os.sendNotification).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
    expect(titles()).toEqual(["Lead", "2 messages need you"]);
  });

  it("a message read before the burst ends never notifies", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(5)]);
    await vi.advanceTimersByTimeAsync(BURST_MS / 2);
    await arrive([mail(5, { unread: false })]);
    await vi.advanceTimersByTimeAsync(BURST_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("no notification for mail that arrives while focused, even if the user then leaves", async () => {
    await mount();
    await arrive([mail(9)]);
    setFocused(false);
    await vi.advanceTimersByTimeAsync(BURST_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("the quick return brings the window forward and opens that message's Inbox thread", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(3)]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    act(() => setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(os.setFocus).toHaveBeenCalled();
    expect(reveal.revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "inbox",
      intent: {
        conversation: "conv-3",
        org: "acme",
        team: "a",
        messageId: 3,
        focusComposer: false,
      },
    });
  });

  it("with the right slot on, the quick return opens the message in the Inbox tile", async () => {
    const real = await vi.importActual<typeof import("@/features/shell/slots/reveal-slot")>(
      "@/features/shell/slots/reveal-slot",
    );
    reveal.revealSlot.mockImplementation(real.revealSlot);
    tiles.open.mockClear();
    useViewerStore.setState({ rightPaneOpen: false });
    useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: true });
    useViewerStore.getState().applyLayout({ kind: "rightSlot", on: true });
    try {
      await mount();
      setFocused(false);
      await arrive([mail(3)]);
      await vi.advanceTimersByTimeAsync(BURST_MS);
      act(() => setFocused(true));
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(tiles.open).toHaveBeenCalledWith("acme:a", "inbox:acme");
      expect(useViewerStore.getState().rightPaneOpen).toBe(false);
    } finally {
      useViewerStore.getState().applyLayout({ kind: "rightSlot", on: false });
      useViewerStore.getState().applyLayout({ kind: "bottomSlot", on: false });
    }
  });

  it("after a notification naming several messages, the quick return opens the Inbox", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(1), mail(2)]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    act(() => setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(reveal.revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "inbox",
      intent: { focusComposer: false },
    });
  });

  describe("the switches", () => {
    it.each<[string, Record<string, boolean>]>([
      ["the mail switch", { needsYouMailNotifications: false }],
      ["the master switch", { osNotifications: false }],
    ])("with %s off: no read, no notification, and the return opens nothing", async (_l, off) => {
      useViewerStore.getState().updateSettings(off);
      await mount();
      setFocused(false);
      await arrive([mail(3)]);
      await vi.advanceTimersByTimeAsync(BURST_MS + LAND_WINDOW_MS / 2);
      expect(reads()).toBe(0);
      expect(os.sendNotification).not.toHaveBeenCalled();
      act(() => setFocused(true));
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(reveal.revealSlot).not.toHaveBeenCalled();
    });

    it("turned back on: mail unread by then is the new baseline; later mail notifies", async () => {
      useViewerStore.getState().updateSettings({ needsYouMailNotifications: false });
      await mount();
      setFocused(false);
      inboxes = { a: [mail(1)] };
      await act(async () => {
        useViewerStore.getState().updateSettings({ needsYouMailNotifications: true });
        await vi.advanceTimersByTimeAsync(0);
      });
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(os.sendNotification).not.toHaveBeenCalled();
      await arrive([mail(1), mail(2)]);
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(sentNotifications()).toEqual([{ title: "Lead", body: "summary 2" }]);
    });
  });

  describe("one read at a time", () => {
    it("changes during a read run one more read after it, not one each", async () => {
      let open!: () => void;
      gate = new Promise((r) => (open = r));
      await mount();
      expect(reads()).toBe(1);
      for (let i = 0; i < 5; i++) await arrive([]);
      expect(reads()).toBe(1);
      gate = null;
      await act(async () => {
        open();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(reads()).toBe(2);
    });

    it("mail that lands while the launch read is out still notifies", async () => {
      let open!: () => void;
      gate = new Promise((r) => (open = r));
      await mount();
      setFocused(false);
      await arrive([mail(5)]);
      gate = null;
      await act(async () => {
        open();
        await vi.advanceTimersByTimeAsync(0);
      });
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(sentNotifications()).toEqual([{ title: "Lead", body: "summary 5" }]);
    });
  });

  describe("across teams", () => {
    beforeEach(() => setTeams("a", "b"));

    it("the same message id in two teams is two messages", async () => {
      await mount();
      setFocused(false);
      inboxes = { b: [mail(7, { fromName: "Reviewer" })] };
      await arrive([mail(7)]);
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(sentNotifications()).toEqual([
        { title: "2 messages need you", body: "Lead: summary 7\nReviewer: summary 7" },
      ]);
    });

    it("a team whose read fails keeps its last read: its old mail never notifies again", async () => {
      inboxes = { a: [], b: [mail(1)] };
      await mount();
      setFocused(false);
      failOnce.add("b");
      await arrive([mail(2)]);
      await arrive([mail(2)]);
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(sentNotifications()).toEqual([{ title: "Lead", body: "summary 2" }]);
      await arrive([mail(1), mail(3, { fromName: "Reviewer" })], "b");
      await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
      expect(sentNotifications()).toEqual([
        { title: "Lead", body: "summary 2" },
        { title: "Reviewer", body: "summary 3" },
      ]);
    });

    it("a team whose first read fails is baselined by its first good read", async () => {
      inboxes = { a: [], b: [mail(1)] };
      failOnce.add("b");
      await mount();
      setFocused(false);
      await arrive([mail(1)], "b");
      await vi.advanceTimersByTimeAsync(BURST_MS * 2);
      expect(os.sendNotification).not.toHaveBeenCalled();
      await arrive([mail(1), mail(2)], "b");
      await vi.advanceTimersByTimeAsync(BURST_MS);
      expect(sentNotifications()).toEqual([{ title: "Lead", body: "summary 2" }]);
    });
  });

  it("the read marks nothing read: the inbox read is the only inbox command", async () => {
    await mount();
    setFocused(false);
    await arrive([mail(4)]);
    await vi.advanceTimersByTimeAsync(BURST_MS);
    act(() => setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(os.sendNotification).toHaveBeenCalledTimes(1);
    const commands = ipc.invoke.mock.calls.map((c) => c[0] as string);
    expect(commands).toContain("agent_read_inbox");
    expect(commands.filter((c) => /inbox|read|mark|ack|archive/.test(c))).toEqual(
      commands.filter((c) => c === "agent_read_inbox"),
    );
    expect(ipc.invoke).toHaveBeenCalledWith("agent_read_inbox", {
      team: { org: "acme", team: "a" },
      query: { scope: "to-human", kind: "needs-you" },
    });
  });
});
