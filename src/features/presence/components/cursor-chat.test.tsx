// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendAgentChat = vi.hoisted(() => vi.fn());
const markInboxMessageRead = vi.hoisted(() => vi.fn(async () => {}));
const revealSlot = vi.hoisted(() => vi.fn());
const thread = vi.hoisted(() => ({ conversation: [] as unknown[] }));

vi.mock("@/features/inbox/send-agent-chat", () => ({ sendAgentChat }));
vi.mock("@/features/shell/slots/reveal-slot", () => ({ revealSlot }));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  markInboxMessageRead,
}));
vi.mock("@/features/inbox/hooks/use-agent-chat", () => ({
  useAgentChat: () => ({
    threadKey: "tab-1",
    sendTo: "team/mira",
    team: TEAM,
    home: TEAM,
    teamMessages: [],
    conversation: thread.conversation,
  }),
}));

import { resetPendingSends } from "@/shared/lib/pending-sends";

import { resetAtCursorForTests, useAtCursorStore } from "../lib/at-cursor";
import type { PresenceItem } from "../lib/presence-item";
import { CursorChat } from "./cursor-chat";

const TEAM = { org: "acme", team: "web" };

const message = (id: number, from: string, text: string, unread = false) => ({
  id,
  team: TEAM,
  conversation: "team/mira",
  from,
  fromName: from,
  to: from === "human" ? "team/mira" : "human",
  toName: null,
  toRole: null,
  text,
  contentType: null,
  createdAtMs: 1_000 * id,
  archivedAtMs: null,
  inReplyTo: null,
  via: null,
  replyTo: null,
  summary: null,
  unread,
  delivery: null,
  kind: "message",
});

const ITEM = {
  session: "tab-1",
  persona: { id: null, name: "Mira", face: { kind: "mark", text: "MI", color: null } },
  context: { task: "Tidy the offsite doc", askedBy: { kind: "person" }, step: null, why: null },
} as unknown as PresenceItem;

/** The chat as the cursor holds it: collapsed until the person opens it. */
function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <CursorChat
      item={ITEM}
      tip={{ x: 20, y: 40 }}
      color={{}}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
    />
  );
}

const chat = () => document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!;
const input = () => screen.getByRole("textbox", { name: "Reply to Mira" });

beforeEach(() => {
  thread.conversation = [
    message(1, "team/mira", "Morning."),
    message(2, "human", "Hi Mira."),
    message(3, "team/mira", "Dates are in."),
    message(4, "human", "Thanks."),
    message(5, "team/mira", "Venue next?"),
    message(6, "team/mira", "Three invoices don't match the bank feed.", true),
  ];
});
afterEach(() => {
  vi.clearAllMocks();
  resetPendingSends();
  resetAtCursorForTests();
});

describe("CursorChat", () => {
  it("collapsed, reads as a chat: face, name, its latest line and a reply box, taking no focus", () => {
    render(<Harness />);
    expect(chat().hasAttribute("data-open")).toBe(false);
    expect(chat().querySelector(".ag-face")).not.toBeNull();
    expect(chat().textContent).toContain("Mira");
    const lines = chat().querySelectorAll(".m");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.textContent).toContain("Three invoices don't match the bank feed.");
    expect(input().getAttribute("placeholder")).toBe("Reply to Mira…");
    expect(document.activeElement).not.toBe(input());
    expect(screen.queryByText(/replies land in both/)).toBeNull();
  });

  it("a click opens it where it is: the Inbox thread's last lines, the rest counted, input focused", () => {
    render(<Harness />);
    fireEvent.click(chat());
    expect(chat().hasAttribute("data-open")).toBe(true);
    expect(chat().getAttribute("role")).toBe("dialog");
    expect(chat().style.left).toBe("34px");
    expect(screen.getByText("Your Inbox thread with Mira · replies land in both")).toBeTruthy();
    expect(chat().querySelectorAll(".m")).toHaveLength(4);
    expect(screen.getByText("2 earlier messages in the Inbox")).toBeTruthy();
    expect(document.activeElement).toBe(input());
  });

  it("focusing the collapsed reply box opens it, docked", () => {
    render(<Harness />);
    fireEvent.focus(input());
    expect(chat().hasAttribute("data-open")).toBe(true);
  });

  it("Esc collapses it", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(chat().hasAttribute("data-open")).toBe(false);
  });

  it("a reply goes as Inbox mail on the same thread, and is marked at the cursor once stored", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.change(input(), { target: { value: "  Yes, chase them.  " } });
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(sendAgentChat).toHaveBeenCalledTimes(1);
    const opts = sendAgentChat.mock.calls[0]![0];
    expect(opts).toMatchObject({
      threadKey: "tab-1",
      to: "team/mira",
      text: "Yes, chase them.",
      fallbackTeam: TEAM,
      team: TEAM,
    });
    expect((input() as HTMLTextAreaElement).value).toBe("");
    expect(screen.getByText("Sent · Mira reads it at its next step")).toBeTruthy();
    act(() => opts.onStored(77));
    expect(useAtCursorStore.getState().byTeam["acme:web"]).toContain(77);
  });

  it("Shift+Enter is a new line, never a send", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.change(input(), { target: { value: "one" } });
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(sendAgentChat).not.toHaveBeenCalled();
  });

  it("the agent's lines shown here are read in the Inbox too, and marked at the cursor, once", () => {
    const { rerender } = render(<Harness />);
    expect(markInboxMessageRead).toHaveBeenCalledTimes(1);
    expect(markInboxMessageRead).toHaveBeenCalledWith(TEAM, 6);
    fireEvent.click(chat());
    rerender(<Harness />);
    expect(markInboxMessageRead).toHaveBeenCalledTimes(1);
    // The agent's shown lines, never the person's own.
    expect(useAtCursorStore.getState().byTeam["acme:web"]).toEqual([6, 3, 5]);
  });

  it("the Inbox link opens the person's Inbox on this thread", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.click(screen.getByRole("button", { name: "Inbox" }));
    expect(revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "inbox",
      intent: { ...TEAM, conversation: "team/mira", messageId: 6, focusComposer: false },
    });
  });

  it("keeps clear of the box the agent works on: below it when that fits", () => {
    render(
      <CursorChat
        item={ITEM}
        tip={{ x: 20, y: 40 }}
        color={{}}
        open
        avoid={new DOMRect(0, 60, 400, 100)}
        onOpen={() => {}}
        onClose={() => {}}
      />,
    );
    // Its own place (top 76) would cover the box (60–160): it sits 8 px under it.
    expect(chat().style.top).toBe("168px");
  });

  it("measures itself only when where it goes changes, never on a render that moves nothing", () => {
    const at = (tip: { x: number; y: number }) => (
      <CursorChat
        item={ITEM}
        tip={tip}
        color={{}}
        open
        avoid={new DOMRect(0, 60, 400, 100)}
        onOpen={() => {}}
        onClose={() => {}}
      />
    );
    const reads = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get");
    const { rerender } = render(at({ x: 20, y: 40 }));
    const first = reads.mock.calls.length;
    expect(first).toBeGreaterThan(0);
    // A presence update re-renders it with equal values (new objects): no layout read.
    for (let i = 0; i < 5; i++) rerender(at({ x: 20, y: 40 }));
    expect(reads.mock.calls.length).toBe(first);
    // The cursor moves: it is placed again.
    rerender(at({ x: 60, y: 40 }));
    expect(reads.mock.calls.length).toBeGreaterThan(first);
    reads.mockRestore();
  });

  it("an HTML card shows as the Inbox shows it when open, and as its preview when collapsed", () => {
    thread.conversation = [
      message(1, "team/mira", "Morning."),
      {
        ...message(2, "team/mira", "<button>Approve</button><p>Approve the venue?</p>"),
        contentType: "html",
        summary: null,
      },
    ];
    render(<Harness />);
    // Collapsed: words, never the card's source.
    expect(chat().textContent).toContain("Mira sent you a card. Open the chat to answer it.");
    expect(chat().textContent).not.toContain("<button>");
    fireEvent.click(chat());
    // Open: the Inbox's own live message body, for the same message.
    const card = chat().querySelector<HTMLElement>(
      '[data-mid="2"] [data-testid="inbox-message-body"]',
    );
    expect(card).not.toBeNull();
    expect(card!.dataset.contentType).toBe("html");
    expect(card!.dataset.live).toBe("true");
  });
});
