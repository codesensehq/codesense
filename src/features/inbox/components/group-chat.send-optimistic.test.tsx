// SPDX-License-Identifier: MIT
/**
 * A story chat's text send shows in the log at once, pending, and becomes the stored message in
 * place: by client id when a read lands before the send returns, by message id after. A failed
 * send stays on its row with its text and a Retry, under the same client id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@/test-utils";
import type { WorkspaceChatMessage } from "@/tauri/commands";

const { invoke, chat, rows } = vi.hoisted(() => ({
  invoke: vi.fn(),
  chat: { messages: [] as WorkspaceChatMessage[] },
  rows: {
    renders: new Map<string, number>(),
    mounts: new Map<string, number>(),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
vi.mock("@/features/workspace-chat/hooks/use-workspace-chat", () => ({
  useWorkspaceChat: () => ({
    messages: chat.messages,
    headId: chat.messages.length,
    loading: false,
    error: null,
    archived: false,
    reload: async () => {},
  }),
}));
vi.mock("@/features/workspace-chat/hooks/use-chat-human-view", () => ({
  useChatHumanView: () => null,
}));
vi.mock("../hooks/use-inbox-sessions", () => ({ useInboxSessions: () => [] }));
// Counts how often each row's body renders and mounts, keyed by its text. The row is the real,
// production one (memo and all): a row the body hands the same props renders nothing, and a row
// that is not memoized renders its body again.
vi.mock("@/features/weft/components/inbox-message-content", async (original) => {
  const actual =
    await original<typeof import("@/features/weft/components/inbox-message-content")>();
  const { useEffect } = await import("react");
  const Counted = (props: React.ComponentProps<typeof actual.InboxMessageContent>) => {
    const text = props.text;
    rows.renders.set(text, (rows.renders.get(text) ?? 0) + 1);
    useEffect(() => {
      rows.mounts.set(text, (rows.mounts.get(text) ?? 0) + 1);
    }, [text]);
    return <actual.InboxMessageContent {...props} />;
  };
  return { ...actual, InboxMessageContent: Counted };
});

import { HUMAN } from "../model";
import { GroupChatPane } from "./group-chat";
import { clearInboxDrafts, InboxViewProvider, type InboxView } from "./inbox-view-context";

// One room per test: a thread's pending sends outlive its pane, so a shared room would carry them.
let ROOM = "";
let roomNo = 0;
const view = {
  me: HUMAN,
  targets: [],
  dir: new Map(),
  messages: [],
  roles: [],
  held: [],
  fallbackTeam: { org: "acme", team: "core" },
  source: "live",
  drafts: "send-optimistic",
  replyTo: () => {},
  goTo: () => {},
} as unknown as InboxView;
const tree = () => (
  <InboxViewProvider value={view}>
    <GroupChatPane room={{ workspaceId: ROOM, sessions: [] }} human />
  </InboxViewProvider>
);

const stored = (id: number, text: string, over: Partial<WorkspaceChatMessage> = {}) =>
  ({
    messageId: id,
    workspaceId: ROOM,
    from: "agent-a",
    fromName: "agent a",
    createdAtMs: 1_700_000_000_000 + id,
    text,
    kind: "chat",
    ...over,
  }) as WorkspaceChatMessage;

/** The sends the app has made, each with a way to settle it. */
type Held = {
  args: Record<string, unknown>;
  ok: (id: number) => void;
  fail: (why: string) => void;
};
let held: Held[] = [];

const box = () => screen.getByLabelText("Compose message") as HTMLTextAreaElement;
const log = () => screen.getByTestId("workspace-chat-body");
const rowsWith = (text: string) =>
  within(log())
    .queryAllByTestId("workspace-chat-message")
    .filter((el) => el.textContent?.includes(text));
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const enter = () => act(async () => void fireEvent.keyDown(box(), { key: "Enter" }));
const lastClientId = () => held.at(-1)!.args.clientId as string;

beforeEach(() => {
  ROOM = `story:ABC-${++roomNo}`;
  clearInboxDrafts();
  chat.messages = [stored(1, "old one"), stored(2, "old two")];
  held = [];
  rows.renders.clear();
  rows.mounts.clear();
  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd !== "workspace_chat_send") return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      held.push({
        args,
        ok: (id) => resolve({ messageId: id, createdAtMs: 1, headId: id, clientId: args.clientId }),
        fail: (why) => reject(new Error(why)),
      });
    });
  });
});

describe("a story chat text send", () => {
  it("shows the message pending at once, before the send resolves, and clears the draft", async () => {
    render(tree());
    write("hello there");
    await enter();
    expect(held).toHaveLength(1);
    const [row] = rowsWith("hello there");
    expect(row).toBeTruthy();
    expect(row.getAttribute("data-send")).toBe("sending");
    expect(box().value).toBe("");
    // The pending row is last in the log.
    const all = within(log()).getAllByTestId("workspace-chat-message");
    expect(all.at(-1)).toBe(row);
    // The send carries the id the row is matched by.
    expect(typeof held[0].args.clientId).toBe("string");
  });

  it("keeps focus in the box through a send, never disabled", async () => {
    render(tree());
    box().focus();
    write("hello");
    await enter();
    expect(box().disabled).toBe(false);
    expect(document.activeElement).toBe(box());
    await act(async () => held[0].ok(3));
    expect(document.activeElement).toBe(box());
  });

  it("becomes the stored row in place when the send returns first, then the read lands", async () => {
    const { rerender } = render(tree());
    write("hello");
    await enter();
    await act(async () => held[0].ok(3));
    // Sent, not read back yet: still one row.
    expect(rowsWith("hello")).toHaveLength(1);
    chat.messages = [
      ...chat.messages,
      stored(3, "hello", { from: HUMAN, clientId: lastClientId() }),
    ];
    rerender(tree());
    const after = rowsWith("hello");
    expect(after).toHaveLength(1);
    expect(after[0].getAttribute("data-send")).toBeNull();
    expect(after[0].getAttribute("data-message-id")).toBe("3");
  });

  it("does not double a message the read returned before the send resolved", async () => {
    const { rerender } = render(tree());
    write("hello");
    await enter();
    chat.messages = [
      ...chat.messages,
      stored(3, "hello", { from: HUMAN, clientId: lastClientId() }),
    ];
    rerender(tree());
    expect(rowsWith("hello")).toHaveLength(1);
    await act(async () => held[0].ok(3));
    expect(rowsWith("hello")).toHaveLength(1);
    expect(rowsWith("hello")[0].getAttribute("data-message-id")).toBe("3");
  });

  it("keeps two quick sends apart, in order, with the box free between them", async () => {
    const { rerender } = render(tree());
    write("first");
    await enter();
    write("second");
    await enter();
    // Both are in the log at once; the second goes out only once the first has settled, so the
    // backend cannot store them the other way round.
    expect(held).toHaveLength(1);
    const texts = within(log())
      .getAllByTestId("workspace-chat-message")
      .map((el) => el.textContent ?? "");
    expect(texts.findIndex((t) => t.includes("first"))).toBeLessThan(
      texts.findIndex((t) => t.includes("second")),
    );
    expect(rowsWith("second")[0].getAttribute("data-send")).toBe("sending");
    await act(async () => held[0].ok(3));
    expect(held).toHaveLength(2);
    expect(held[0].args.clientId).not.toBe(held[1].args.clientId);
    await act(async () => held[1].ok(4));
    chat.messages = [
      ...chat.messages,
      stored(3, "first", { from: HUMAN, clientId: held[0].args.clientId as string }),
      stored(4, "second", { from: HUMAN, clientId: held[1].args.clientId as string }),
    ];
    rerender(tree());
    expect(rowsWith("first")).toHaveLength(1);
    expect(rowsWith("second")).toHaveLength(1);
  });

  it("leaves a failed send on its row with its text, and Retry sends it again under the same id", async () => {
    const { rerender } = render(tree());
    write("keep me");
    await enter();
    const clientId = lastClientId();
    await act(async () => held[0].fail("offline"));
    const [failed] = rowsWith("keep me");
    expect(failed.getAttribute("data-send")).toBe("failed");
    expect(within(failed).getByRole("alert").textContent).toContain("offline");
    await act(
      async () => void fireEvent.click(within(failed).getByRole("button", { name: "Retry" })),
    );
    expect(held).toHaveLength(2);
    expect(held[1].args.clientId).toBe(clientId);
    expect(rowsWith("keep me")[0].getAttribute("data-send")).toBe("sending");
    await act(async () => held[1].ok(3));
    chat.messages = [...chat.messages, stored(3, "keep me", { from: HUMAN, clientId })];
    rerender(tree());
    expect(rowsWith("keep me")).toHaveLength(1);
    expect(rowsWith("keep me")[0].getAttribute("data-send")).toBeNull();
  });

  it("neither remounts nor re-renders an existing row across a send and its reconcile", async () => {
    const { rerender } = render(tree());
    const before = new Map(rows.renders);
    expect(before.get("old one")).toBe(1);
    write("brand new");
    await enter();
    await act(async () => held[0].ok(3));
    chat.messages = [
      ...chat.messages,
      stored(3, "brand new", { from: HUMAN, clientId: lastClientId() }),
    ];
    rerender(tree());
    for (const text of ["old one", "old two"]) {
      expect(rows.renders.get(text), `${text} renders`).toBe(before.get(text));
      expect(rows.mounts.get(text), `${text} mounts`).toBe(1);
    }
    // The pending row and the stored one it became are one mounted row.
    expect(rows.mounts.get("brand new")).toBe(1);
  });
});
