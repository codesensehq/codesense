// SPDX-License-Identifier: MIT
/**
 * The chat at the cursor is the chat tile's own chat: the same message, media and all, draws the
 * same in both, and its composer has the tile's controls (attach, GIF, emoji, ■ Interrupt while a
 * turn runs) with no CLI switch. Dragging it moves it by a transform alone and never re-mounts or
 * re-places its thread before it is let go.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, within } from "@/test-utils";

const readInboxMedia = vi.hoisted(() => vi.fn());
vi.mock("@/tauri/commands", async (original) => ({
  ...(await original<typeof import("@/tauri/commands")>()),
  readInboxMedia,
  loadInboxMedia: vi.fn(async () => undefined),
  markInboxMessageRead: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => undefined),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("@/features/dashboard/components/markdown-viewer", () => ({ MarkdownViewer: () => null }));
const interrupt = vi.hoisted(() => vi.fn());
vi.mock("@/features/viewer/components/agent-tile-body", async (original) => ({
  ...(await original<typeof import("@/features/viewer/components/agent-tile-body")>()),
  useAgentTileInterrupt: () => interrupt,
}));

const TEAM = { org: "acme", team: "web" };
const SHA = "a".repeat(64);
const MIRA = {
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
};
const MEME = {
  id: 7,
  team: TEAM,
  conversation: "team/mira",
  from: "team/mira",
  fromName: "Mira",
  to: "human",
  toName: null,
  toRole: null,
  text: "When the build goes green **first time**",
  contentType: "markdown",
  createdAtMs: Date.UTC(2026, 11, 11, 15, 0),
  archivedAtMs: null,
  inReplyTo: null,
  via: null,
  replyTo: null,
  summary: null,
  unread: false,
  delivery: null,
  kind: "message",
  attachments: [
    {
      kind: "image",
      sha256: SHA,
      mime: "image/gif",
      width: 320,
      height: 180,
      alt: "a cat waving",
      sourceUrl: "https://media.example/cat.gif",
      sourceHost: "media.example",
      state: "cached",
      retryable: false,
    },
  ],
};
const thread = vi.hoisted(() => ({ conversation: [] as unknown[] }));
vi.mock("@/features/inbox/hooks/use-agent-chat", () => ({
  useAgentChat: () => ({
    row: null,
    handle: "team/mira",
    anchor: "team/mira",
    chatKey: "team/mira",
    threadKey: "team/mira",
    sendTo: "team/mira",
    team: TEAM,
    home: TEAM,
    data: {},
    source: "live",
    error: null,
    reload: () => {},
    roles: [],
    roleSessions: [],
    peers: [],
    messages: thread.conversation,
    dir: new Map([["team/mira", MIRA]]),
    teamMessages: thread.conversation,
    conversation: thread.conversation,
  }),
}));

import { AgentChatStateContext } from "@/features/inbox/components/agent-chat-state";
import { ChatOverlay } from "@/features/inbox/components/chat-overlay";
import { clearInboxDrafts } from "@/features/inbox/components/inbox-view-context";
import { resetPendingSends } from "@/shared/lib/pending-sends";

import { resetAtCursorForTests } from "../lib/at-cursor";
import type { PresenceItem } from "../lib/presence-item";
import { CursorChat } from "./cursor-chat";

const ITEM = {
  session: "tab-1",
  persona: { id: null, name: "Mira", face: { kind: "mark", text: "MI", color: null } },
  context: { task: "Tidy the offsite doc", askedBy: { kind: "person" }, step: null, why: null },
} as unknown as PresenceItem;

function popover(props: Partial<Parameters<typeof CursorChat>[0]> = {}) {
  return (
    <CursorChat
      item={ITEM}
      tip={{ x: 20, y: 40 }}
      color={{}}
      open
      onOpen={() => {}}
      onClose={() => {}}
      {...props}
    />
  );
}

function tile() {
  return (
    <AgentChatStateContext.Provider value={{ interrupt, waiting: null, lastMessages: null }}>
      <ChatOverlay
        tabId="tab-1"
        sessionId="tab-1"
        teamKey="acme:web"
        composeRequest={0}
        size={{ width: 420, height: 640 }}
      />
    </AgentChatStateContext.Provider>
  );
}

/** A message's bubble as drawn: its body and media, without the per-surface marks around it. */
const bubbleOf = (root: HTMLElement) =>
  root.querySelector<HTMLElement>('[data-mid="acme/web#7"] .bub')?.innerHTML ?? null;
/** The composer's controls, by name. */
const controlsOf = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>(".ibx-box button")].map((b) =>
    b.getAttribute("aria-label"),
  );

beforeEach(() => {
  thread.conversation = [MEME];
  readInboxMedia.mockResolvedValue(new Blob(["GIF89a"], { type: "image/gif" }));
  URL.createObjectURL = vi.fn(() => "blob:cat");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.clearAllMocks();
  resetPendingSends();
  resetAtCursorForTests();
  clearInboxDrafts();
});

describe("the chat at the cursor is the chat tile's chat", () => {
  it("draws the same message, media and all, as the chat tile does", async () => {
    const inTile = render(tile());
    await act(async () => {});
    const tileBubble = bubbleOf(inTile.container);
    inTile.unmount();
    render(popover());
    await act(async () => {});
    const chat = document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!;
    expect(tileBubble).not.toBeNull();
    expect(tileBubble).toContain("a cat waving");
    expect(bubbleOf(chat)).toBe(tileBubble);
  });

  it("has the chat tile's composer controls, ■ Interrupt while a turn runs, and no CLI switch", async () => {
    const inTile = render(tile());
    await act(async () => {});
    const tileControls = controlsOf(inTile.container);
    inTile.unmount();
    render(popover());
    await act(async () => {});
    const chat = document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!;
    expect(tileControls).toEqual(
      expect.arrayContaining(["Attach an image", "Add a GIF", "Interrupt, Esc"]),
    );
    expect(controlsOf(chat)).toEqual(tileControls);
    fireEvent.click(within(chat).getByRole("button", { name: "Interrupt, Esc" }));
    expect(interrupt).toHaveBeenCalledTimes(1);
    expect(chat.querySelector('[role="radiogroup"][aria-label="Chat or CLI"]')).toBeNull();
    // Its placeholder is one line: the shared composer's, never "Reply to …".
    expect(within(chat).getByRole("textbox", { name: "Message" }).getAttribute("placeholder")).toBe(
      "Message Mira",
    );
  });
});

describe("dragging the chat at the cursor", () => {
  it("moves it by a transform alone, never re-mounting or re-placing its thread until let go", async () => {
    const onMove = vi.fn();
    const { rerender } = render(popover({ onMove }));
    await act(async () => {});
    const chat = document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!;
    const thread = chat.querySelector('[data-testid="ibx-msgs"]');
    const head = chat.querySelector<HTMLElement>("[data-drag-handle]")!;
    const start = { left: chat.style.left, top: chat.style.top };
    fireEvent.pointerDown(head, { button: 0, clientX: 100, clientY: 100 });
    for (let i = 1; i <= 5; i++) {
      fireEvent.pointerMove(window, { clientX: 100 + i * 10, clientY: 100 + i * 5 });
      // The agent works on meanwhile: the box it works on moves, which re-placed it mid-drag.
      rerender(popover({ onMove, avoid: new DOMRect(0, 40 + i * 20, 400, 100) }));
      expect(chat.style.left).toBe(start.left);
      expect(chat.style.top).toBe(start.top);
      expect(chat.style.transform).toBe(`translate(${i * 10}px, ${i * 5}px)`);
    }
    expect(document.querySelector('[data-cursor-chat="tab-1"]')).toBe(chat);
    expect(chat.querySelector('[data-testid="ibx-msgs"]')).toBe(thread);
    fireEvent.pointerUp(window);
    expect(chat.style.transform).toBe("");
    const left = parseFloat(start.left) + 50;
    const top = parseFloat(start.top) + 25;
    expect([chat.style.left, chat.style.top]).toEqual([`${left}px`, `${top}px`]);
    expect(onMove).toHaveBeenCalledWith({ left, top });
    expect(chat.querySelector('[data-testid="ibx-msgs"]')).toBe(thread);
  });
});
