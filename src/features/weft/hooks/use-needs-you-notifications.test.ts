// SPDX-License-Identifier: MIT
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttentionBoardDto, AttentionRowDto, InboxMessageRow } from "@/tauri/commands";

// ── The board seam: board rows are not a notification source ──
let board: AttentionBoardDto | null = null;
vi.mock("./use-attention-board", () => ({
  useAttentionBoard: () => ({ board, error: null, degraded: null, reload: () => {} }),
}));

// ── The IPC: the inbox read is answered from `inbox`; every command is recorded ──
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

// ── The OS boundary: the Tauri notification plugin and window ──
const os = vi.hoisted(() => ({
  sendNotification: vi.fn(),
  setFocus: vi.fn(),
  revealSlot: vi.fn(),
  focusCb: null as null | ((e: { payload: boolean }) => void),
}));
vi.mock("@/features/shell/slots/reveal-slot", () => ({ revealSlot: os.revealSlot }));
vi.mock("@tauri-apps/plugin-notification", () => ({
  isPermissionGranted: () => Promise.resolve(true),
  requestPermission: () => Promise.resolve("granted"),
  sendNotification: os.sendNotification,
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFocused: () => Promise.resolve(true),
    onFocusChanged: (cb: (e: { payload: boolean }) => void) => {
      os.focusCb = cb;
      return Promise.resolve(() => {});
    },
    setBadgeCount: () => Promise.resolve(),
    unminimize: () => Promise.resolve(),
    show: () => Promise.resolve(),
    setFocus: () => {
      os.setFocus();
      return Promise.resolve();
    },
  }),
}));

import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import {
  BURST_MS,
  COOLDOWN_MS,
  LAND_WINDOW_MS,
  startAttentionAlerts,
} from "@/features/viewer/lib/attention-alerts-controller";
import { selectNewNeedsYou, useNeedsYouNotifications } from "./use-needs-you-notifications";

function row(id: number, summary = `item ${id}`): AttentionRowDto {
  return { id, summary, source: null, ref: null, initiator: "agent" };
}

describe("selectNewNeedsYou (the de-dup core)", () => {
  it("returns only ids not already seen and rebuilds the seen-set from current rows", () => {
    const first = selectNewNeedsYou(new Set(), [row(1), row(2)]);
    expect(first.newRows.map((r) => r.id)).toEqual([1, 2]);
    expect([...first.nextSeen].sort()).toEqual([1, 2]);

    // Re-deliver the same rows → nothing new (idempotent on id).
    const again = selectNewNeedsYou(first.nextSeen, [row(1), row(2)]);
    expect(again.newRows).toEqual([]);

    // A new id arrives → only it is new.
    const third = selectNewNeedsYou(again.nextSeen, [row(1), row(2), row(3)]);
    expect(third.newRows.map((r) => r.id)).toEqual([3]);
  });

  it("forgets a resolved id so its later return re-notifies", () => {
    const seen = new Set([1]);
    const gone = selectNewNeedsYou(seen, []);
    expect(gone.nextSeen.has(1)).toBe(false);
    const back = selectNewNeedsYou(gone.nextSeen, [row(1)]);
    expect(back.newRows.map((r) => r.id)).toEqual([1]);
  });
});

/** A message to the person in the one team. */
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
  let inbox: InboxMessageRow[] = [];
  let stop: () => void = () => {};
  const setFocused = (f: boolean) => os.focusCb?.({ payload: f });
  const bodies = () =>
    os.sendNotification.mock.calls.map((c) => c[0] as { title: string; body: string });
  /** New mail lands: the inbox changes and the notifier hears it. */
  const arrive = async (...rows: InboxMessageRow[]) => {
    inbox = rows;
    await act(async () => {
      for (const l of ipc.listeners) l.handler();
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  const mount = async () => {
    renderHook(() => useNeedsYouNotifications());
    await act(() => vi.advanceTimersByTimeAsync(0));
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    inbox = [];
    board = null;
    ipc.listeners = [];
    ipc.invoke.mockReset().mockImplementation(async (cmd: string) => {
      if (cmd === "agent_read_inbox")
        return { conversations: [], hasMore: false, messages: inbox, humanUnread: 0 };
      return undefined;
    });
    os.sendNotification.mockReset();
    os.setFocus.mockReset();
    os.revealSlot.mockReset();
    useOrgStore.setState({
      activeOrgSlug: "acme",
      activeTeamName: "default",
      orgs: [{ slug: "acme", teams: [{ name: "default" }] }] as ReturnType<
        typeof useOrgStore.getState
      >["orgs"],
    });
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
    inbox = [mail(1), mail(2)];
    setFocused(false);
    await mount();
    await arrive(mail(1), mail(2));
    await vi.advanceTimersByTimeAsync(BURST_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("one notification per new needs-you message while unfocused, never twice", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(7, { fromName: "Planner", summary: "Pick a plan" }));
    await arrive(mail(7, { fromName: "Planner", summary: "Pick a plan" }));
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS * 2);
    expect(bodies()).toEqual([{ title: "Planner", body: "Pick a plan" }]);
  });

  it("with no sender name or summary: 'An agent' and the first line, trimmed", async () => {
    await mount();
    setFocused(false);
    await arrive(
      mail(8, { fromName: "  ", summary: null, text: "\n  Approve the deploy?  \nmore" }),
    );
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(bodies()).toEqual([{ title: "An agent", body: "Approve the deploy?" }]);
  });

  it.each<[string, Partial<InboxMessageRow>]>([
    ["an update", { kind: "update" }],
    ["a read message", { unread: false }],
    ["an archived message", { archivedAtMs: 5 }],
    ["mail not to the person", { toHuman: false }],
  ])("%s does not notify", async (_label, over) => {
    await mount();
    setFocused(false);
    await arrive(mail(9, over));
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("a burst in one read is one notification: N messages need you", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(1), mail(2));
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(bodies()).toEqual([
      { title: "2 messages need you", body: "Lead: summary 1\nLead: summary 2" },
    ]);
  });

  it("shares the throttle: what arrives during the cooldown is summarised once it ends", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(1));
    await vi.advanceTimersByTimeAsync(BURST_MS);
    await arrive(mail(1), mail(2));
    await arrive(mail(1), mail(2), mail(3));
    await vi.advanceTimersByTimeAsync(BURST_MS);
    expect(os.sendNotification).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(COOLDOWN_MS);
    expect(bodies().map((b) => b.title)).toEqual(["Lead", "2 messages need you"]);
  });

  it("a message read before the burst ends never notifies", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(5));
    await vi.advanceTimersByTimeAsync(BURST_MS / 2);
    await arrive(mail(5, { unread: false }));
    await vi.advanceTimersByTimeAsync(BURST_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("no notification for mail that arrives while focused, even if the user then leaves", async () => {
    await mount();
    await arrive(mail(9));
    setFocused(false);
    await vi.advanceTimersByTimeAsync(BURST_MS * 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
  });

  it("the quick return opens that message's Inbox thread", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(3));
    await vi.advanceTimersByTimeAsync(BURST_MS);
    act(() => setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(os.setFocus).toHaveBeenCalled();
    expect(os.revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "inbox",
      intent: {
        conversation: "conv-3",
        org: "acme",
        team: "default",
        messageId: 3,
        focusComposer: false,
      },
    });
  });

  it("after a notification naming several messages, the quick return opens the Inbox", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(1), mail(2));
    await vi.advanceTimersByTimeAsync(BURST_MS);
    act(() => setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(os.revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "inbox",
      intent: { focusComposer: false },
    });
  });

  it("reveals only for a notified item: with the mail switch off, the return opens nothing", async () => {
    useViewerStore.getState().updateSettings({ needsYouMailNotifications: false });
    await mount();
    setFocused(false);
    await arrive(mail(3));
    await vi.advanceTimersByTimeAsync(BURST_MS + LAND_WINDOW_MS / 2);
    expect(os.sendNotification).not.toHaveBeenCalled();
    act(() => setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(os.revealSlot).not.toHaveBeenCalled();
  });

  it.each(["awaiting-answer", "needs-approval", "awaiting-validation", "needs-attention"] as const)(
    "a board arrival (`%s`) raises no OS notification",
    async (need) => {
      board = { youOwe: [], owedToYou: [], onAgent: [], parked: [], doneUnacked: [] };
      await mount();
      setFocused(false);
      board = { ...board, youOwe: [{ ...row(11, `agent: ${need}`), source: "post", need }] };
      await arrive();
      await vi.advanceTimersByTimeAsync(COOLDOWN_MS * 2);
      expect(os.sendNotification).not.toHaveBeenCalled();
    },
  );

  it("the read marks nothing read: the inbox read is the only inbox command", async () => {
    await mount();
    setFocused(false);
    await arrive(mail(4));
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
      team: { org: "acme", team: "default" },
      query: { scope: "to-human", kind: "needs-you" },
    });
  });
});
