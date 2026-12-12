// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from "@/test-utils";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sendAgentChat = vi.hoisted(() => vi.fn());
const markInboxMessageRead = vi.hoisted(() => vi.fn(async () => {}));
const revealSlot = vi.hoisted(() => vi.fn());
const presencePause = vi.hoisted(() => vi.fn(async () => true));
const thread = vi.hoisted(() => ({ conversation: [] as unknown[] }));

vi.mock("@/features/inbox/send-agent-chat", () => ({ sendAgentChat }));
vi.mock("@/features/shell/slots/reveal-slot", () => ({ revealSlot }));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  markInboxMessageRead,
  presencePause,
}));
vi.mock("@/features/inbox/hooks/use-agent-chat", () => ({
  useAgentChat: () => ({
    row: null,
    handle: "team/mira",
    anchor: "team/mira",
    chatKey: "tab-1",
    threadKey: "tab-1",
    sendTo: "team/mira",
    team: TEAM,
    home: TEAM,
    data: {},
    source: "live",
    roles: [],
    roleSessions: [],
    dir: new Map([
      [
        "team/mira",
        {
          key: "team/mira",
          name: "Mira",
          kind: "session",
          state: "running",
          where: "local",
          launchedBy: null,
          roles: [],
          agent: null,
          color: "#888",
          progress: null,
        },
      ],
    ]),
    teamMessages: thread.conversation,
    conversation: thread.conversation,
  }),
}));

import { resetPendingSends } from "@/shared/lib/pending-sends";

import { resetAtCursorForTests, useAtCursorStore } from "../lib/at-cursor";
import { usePresenceStore } from "../lib/presence-store";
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
const collapsedBox = () => screen.getByRole("textbox", { name: "Message Mira" });
const composer = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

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
    expect(collapsedBox().getAttribute("placeholder")).toBe("Message Mira");
    expect(document.activeElement).not.toBe(collapsedBox());
  });

  it("a click opens it where it is: the chat tile's own thread and composer, composer focused", () => {
    render(<Harness />);
    fireEvent.click(chat());
    expect(chat().hasAttribute("data-open")).toBe(true);
    expect(chat().getAttribute("role")).toBe("dialog");
    expect(chat().style.left).toBe("34px");
    // One thread in two places: no note saying so, and no "earlier messages" count.
    expect(screen.queryByText(/replies land in both/)).toBeNull();
    expect(screen.queryByText(/earlier messages/)).toBeNull();
    expect(chat().querySelectorAll(".ibx-m")).toHaveLength(6);
    expect(document.activeElement).toBe(composer());
  });

  it("focusing the collapsed reply box opens it, docked", () => {
    render(<Harness />);
    fireEvent.focus(collapsedBox());
    expect(chat().hasAttribute("data-open")).toBe(true);
  });

  it("Esc collapses it", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.keyDown(composer(), { key: "Escape" });
    expect(chat().hasAttribute("data-open")).toBe(false);
  });

  it("an Esc a layer inside it already took (a reaction popover closing) leaves it open", () => {
    render(<Harness />);
    fireEvent.click(chat());
    // As Radix's dismissable layer does on a message's reaction popover: it closes the popover and
    // prevents the key's default.
    const layer = chat().querySelector<HTMLElement>(".ibx-m")!;
    layer.addEventListener("keydown", (e) => e.preventDefault());
    fireEvent.keyDown(layer, { key: "Escape" });
    expect(chat().hasAttribute("data-open")).toBe(true);
    // The next Esc, from the composer, collapses it.
    fireEvent.keyDown(composer(), { key: "Escape" });
    expect(chat().hasAttribute("data-open")).toBe(false);
  });

  it("a reply goes out as the chat tile sends it, on the same thread, marked at the cursor once stored", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.change(composer(), { target: { value: "Yes, chase them." } });
    fireEvent.keyDown(composer(), { key: "Enter" });
    expect(sendAgentChat).toHaveBeenCalledTimes(1);
    const opts = sendAgentChat.mock.calls[0]![0];
    expect(opts).toMatchObject({
      threadKey: "tab-1",
      to: "team/mira",
      text: "Yes, chase them.",
      fallbackTeam: TEAM,
    });
    expect(composer().value).toBe("");
    act(() => opts.onStored(77));
    expect(useAtCursorStore.getState().byTeam["acme:web"]).toContain(77);
  });

  it("Shift+Enter is a new line, never a send", () => {
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.change(composer(), { target: { value: "one" } });
    fireEvent.keyDown(composer(), { key: "Enter", shiftKey: true });
    expect(sendAgentChat).not.toHaveBeenCalled();
  });

  it("the agent's lines shown here are read in the chat tile too, and marked at the cursor, once", () => {
    const { rerender } = render(<Harness />);
    expect(markInboxMessageRead).toHaveBeenCalledTimes(1);
    expect(markInboxMessageRead).toHaveBeenCalledWith(TEAM, 6);
    fireEvent.click(chat());
    rerender(<Harness />);
    expect(markInboxMessageRead).toHaveBeenCalledTimes(1);
    // The agent's newest lines, never the person's own.
    expect(useAtCursorStore.getState().byTeam["acme:web"]).toEqual([6, 3, 5]);
  });

  it("Chat opens this thread in the right pane", () => {
    render(<Harness />);
    fireEvent.click(chat());
    expect(screen.queryByRole("button", { name: "Inbox" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(revealSlot).toHaveBeenCalledWith("right-pane", {
      surface: "inbox",
      intent: { ...TEAM, conversation: "team/mira", messageId: 6, focusComposer: false },
    });
  });

  it("Pause driving is an icon with a tooltip saying the agent keeps working; paused, Resume driving", () => {
    render(<Harness />);
    fireEvent.click(chat());
    const pause = screen.getByRole("button", {
      name: "Pause driving: stops Mira using your apps; Mira keeps working",
    });
    expect(pause.querySelector("svg")).not.toBeNull();
    expect(pause.textContent).toBe("");
    act(() =>
      usePresenceStore.setState((s) => ({
        bySession: { ...s.bySession, "tab-1": { ...s.bySession["tab-1"], paused: true } as never },
      })),
    );
    expect(
      screen.getByRole("button", { name: "Resume driving: Mira uses your apps again" }),
    ).toBeTruthy();
  });

  it("Pause asks the engine, named, and shows the engine's event alone, not one of its own", async () => {
    usePresenceStore.setState({ bySession: {} });
    const apply = vi.spyOn(usePresenceStore.getState(), "apply");
    render(<Harness />);
    fireEvent.click(chat());
    fireEvent.click(
      screen.getByRole("button", {
        name: "Pause driving: stops Mira using your apps; Mira keeps working",
      }),
    );
    await act(async () => {});
    expect(presencePause).toHaveBeenCalledWith("tab-1", "Mira");
    expect(apply).not.toHaveBeenCalledWith(expect.objectContaining({ phase: "paused" }));
    apply.mockRestore();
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

  it("an HTML card shows as the chat tile shows it when open, and as its preview when collapsed", () => {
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
    // Open: the chat tile's own live message body, for the same message.
    const card = chat().querySelector<HTMLElement>(
      '[data-mid="acme/web#2"] [data-testid="inbox-message-body"]',
    );
    expect(card).not.toBeNull();
    expect(card!.dataset.contentType).toBe("html");
    expect(card!.dataset.live).toBe("true");
  });
});
