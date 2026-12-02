// SPDX-License-Identifier: MIT
/**
 * The agent chat's text send (the quick composer under a conversation) shows at once as a
 * pending row, becomes the stored message in place by client id or message id, and a failed send
 * stays on its row with its text and a Retry that sends under the same client id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { act, fireEvent, render, screen, within } from "@/test-utils";

import type { SessionListRow } from "@/tauri/commands";

import type { ConversationMessage } from "../api";
import { HUMAN, buildDirectory, roleSummaries } from "../model";
import { InboxViewProvider, clearInboxDrafts, type InboxView } from "./inbox-view-context";
import { Conversation } from "./threads-lens";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));

type SendOpts = {
  text: string;
  clientId?: string;
  onStored?: (messageId: number) => void;
  onFailed?: (why: string, retryable?: boolean) => void;
};
/** The sends the composer made, each held until the test settles it. */
type Held = SendOpts & {
  ok: (id: number) => void;
  fail: (why: string, retryable?: boolean) => void;
};
const held = vi.hoisted(() => ({ sends: [] as unknown[] }));
const sends = () => held.sends as Held[];
const sendFromInbox = vi.hoisted(() =>
  vi.fn(
    (opts: SendOpts) =>
      new Promise<boolean>((resolve) => {
        held.sends.push({
          ...opts,
          ok: (id: number) => {
            opts.onStored?.(id);
            resolve(true);
          },
          fail: (why: string, retryable = true) => {
            opts.onFailed?.(why, retryable);
            resolve(false);
          },
        });
      }),
  ),
);
vi.mock("../actions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../actions")>()),
  sendFromInbox,
}));

// Counts how often each message's body renders: one render of a row is one render of its body.
const bodyRenders = vi.hoisted(() => new Map<string, number>());
vi.mock("./primitives", async (original) => {
  const actual = await original<typeof import("./primitives")>();
  return {
    ...actual,
    MessageBody: (props: React.ComponentProps<typeof actual.MessageBody>) => {
      bodyRenders.set(props.m.text, (bodyRenders.get(props.m.text) ?? 0) + 1);
      return <actual.MessageBody {...props} />;
    },
  };
});

const AGENT = "worker-1";
const NOW = new Date(2026, 9, 5, 9, 0).getTime();
const msg = (id: number, m: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id,
  team: { org: "acme", team: "backend" },
  from: AGENT,
  fromName: AGENT,
  to: HUMAN,
  toName: HUMAN,
  toRole: null,
  text: `m${id}`,
  contentType: "plain",
  createdAtMs: NOW + id * 60_000,
  archivedAtMs: null,
  inReplyTo: null,
  via: null,
  replyTo: null,
  summary: null,
  unread: false,
  delivery: null,
  kind: "update",
  ...m,
});
const mine = (id: number, text: string, clientId?: string) =>
  msg(id, { from: HUMAN, fromName: HUMAN, to: AGENT, toName: AGENT, text, clientId });

let key = AGENT;
let n = 0;
/** One agent per test: a thread's pending sends outlive its chat, so a shared one would carry them. */
const sessionRow = (state: string, progress: unknown = null) =>
  ({
    handle: AGENT,
    displayName: AGENT,
    state,
    role: null,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    progress,
  }) as unknown as SessionListRow;
// Enough of the person's pins for a Pin on each plain message, the same object every render.
const PINS = {
  stateOf: () => ({
    pinnedBy: null,
    atCap: false,
    label: "Pin",
    busy: false,
    choosing: false,
    capCount: null,
  }),
  toggle: () => {},
  note: null,
  chooser: null,
  focusPin: null,
  focusDone: () => {},
  live: "",
};
const tree = (
  messages: ConversationMessage[],
  opts: { sessions?: SessionListRow[]; pins?: boolean; avatars?: boolean } = {},
) => {
  const dir = buildDirectory(opts.sessions ?? [], messages, {});
  const view: InboxView = {
    me: HUMAN,
    targets: [key],
    dir,
    messages,
    roles: roleSummaries(dir, messages),
    held: [],
    fallbackTeam: { org: "acme", team: "backend" },
    source: "live",
    replyTo: () => {},
    goTo: () => {},
  };
  return (
    <InboxViewProvider value={view}>
      <Conversation
        thread={{ key, messages }}
        request={null}
        defaultTo={key}
        quick
        avatars={opts.avatars}
        pins={opts.pins ? (PINS as never) : null}
      />
    </InboxViewProvider>
  );
};

const box = () => screen.getByLabelText("Message") as HTMLTextAreaElement;
const rowsWith = (text: string) =>
  screen
    .getAllByRole("region", { name: /Conversation with/ })
    .flatMap((r) => [...r.querySelectorAll<HTMLElement>(".ibx-m")])
    .filter((el) => el.textContent?.includes(text));
const write = (text: string) => fireEvent.change(box(), { target: { value: text } });
const enter = () => act(async () => void fireEvent.keyDown(box(), { key: "Enter" }));

beforeEach(() => {
  key = `${AGENT}-${++n}`;
  clearInboxDrafts();
  held.sends = [];
  bodyRenders.clear();
  sendFromInbox.mockClear();
});

describe("the agent chat's text send", () => {
  it("shows the message pending at once, before the send resolves, and clears the draft", async () => {
    render(tree([msg(1)]));
    write("hello there");
    await enter();
    expect(sends()).toHaveLength(1);
    expect(typeof sends()[0].clientId).toBe("string");
    const [row] = rowsWith("hello there");
    expect(row).toBeTruthy();
    expect(row.getAttribute("data-send")).toBe("sending");
    expect(box().value).toBe("");
    // At the foot of the thread, after the agent's message.
    const all = [...document.querySelectorAll(".ibx-m")];
    expect(all.at(-1)).toBe(row);
  });

  it("keeps focus in the box, free for the next message, through a send", async () => {
    render(tree([msg(1)]));
    box().focus();
    write("one");
    await enter();
    expect(box().readOnly).toBe(false);
    expect(document.activeElement).toBe(box());
  });

  it("becomes the stored row in place when the send returns first, then the read lands", async () => {
    const { rerender } = render(tree([msg(1)]));
    write("hello");
    await enter();
    await act(async () => sends()[0].ok(7));
    expect(rowsWith("hello")).toHaveLength(1);
    rerender(tree([msg(1), mine(7, "hello", sends()[0].clientId)]));
    const rows = rowsWith("hello");
    expect(rows).toHaveLength(1);
    expect(rows[0].getAttribute("data-send")).toBeNull();
  });

  it("matches by message id when the read has no client id", async () => {
    const { rerender } = render(tree([msg(1)]));
    write("hello");
    await enter();
    await act(async () => sends()[0].ok(7));
    rerender(tree([msg(1), mine(7, "hello")]));
    expect(rowsWith("hello")).toHaveLength(1);
    expect(rowsWith("hello")[0].getAttribute("data-send")).toBeNull();
  });

  it("does not double a message the read returned before the send resolved", async () => {
    const { rerender } = render(tree([msg(1)]));
    write("hello");
    await enter();
    rerender(tree([msg(1), mine(7, "hello", sends()[0].clientId)]));
    expect(rowsWith("hello")).toHaveLength(1);
    await act(async () => sends()[0].ok(7));
    expect(rowsWith("hello")).toHaveLength(1);
  });

  it("keeps two quick sends apart and in order, and delivers them one after the other", async () => {
    const { rerender } = render(tree([msg(1)]));
    write("first");
    await enter();
    write("second");
    await enter();
    // Both are in the thread at once; the second goes out only once the first has settled, so
    // the backend cannot store them the other way round.
    expect(sends().map((s) => s.text)).toEqual(["first"]);
    const order = [...document.querySelectorAll(".ibx-m")].map((el) => el.textContent ?? "");
    expect(order.findIndex((t) => t.includes("first"))).toBeLessThan(
      order.findIndex((t) => t.includes("second")),
    );
    expect(rowsWith("second")[0].getAttribute("data-send")).toBe("sending");
    await act(async () => sends()[0].ok(7));
    expect(sends().map((s) => s.text)).toEqual(["first", "second"]);
    expect(sends()[0].clientId).not.toBe(sends()[1].clientId);
    await act(async () => sends()[1].ok(8));
    rerender(
      tree([msg(1), mine(7, "first", sends()[0].clientId), mine(8, "second", sends()[1].clientId)]),
    );
    expect(rowsWith("first")).toHaveLength(1);
    expect(rowsWith("second")).toHaveLength(1);
  });

  it("leaves a failed send on its row with its text; Retry sends it again under the same id", async () => {
    const { rerender } = render(tree([msg(1)]));
    write("keep me");
    await enter();
    const clientId = sends()[0].clientId;
    await act(async () => sends()[0].fail("the team is not synced."));
    const [failed] = rowsWith("keep me");
    expect(failed.getAttribute("data-send")).toBe("failed");
    expect(within(failed).getByRole("alert").textContent).toContain("the team is not synced");
    await act(
      async () => void fireEvent.click(within(failed).getByRole("button", { name: "Retry" })),
    );
    expect(sends()).toHaveLength(2);
    expect(sends()[1].clientId).toBe(clientId);
    expect(sends()[1].text).toBe("keep me");
    await act(async () => sends()[1].ok(9));
    rerender(tree([msg(1), mine(9, "keep me", clientId)]));
    expect(rowsWith("keep me")).toHaveLength(1);
    expect(rowsWith("keep me")[0].getAttribute("data-send")).toBeNull();
  });

  it("offers no Retry for a send the backend refused, and Dismiss drops the row", async () => {
    render(tree([msg(1)]));
    write("nope");
    await enter();
    await act(async () => sends()[0].fail("no team to send it in", false));
    const [failed] = rowsWith("nope");
    expect(within(failed).queryByRole("button", { name: "Retry" })).toBeNull();
    await act(
      async () => void fireEvent.click(within(failed).getByRole("button", { name: "Dismiss" })),
    );
    expect(rowsWith("nope")).toHaveLength(0);
  });

  it("neither remounts nor re-renders an existing row across a send and its reconcile", async () => {
    const first = msg(1);
    const second = msg(2);
    const { rerender } = render(tree([first, second]));
    const nodes = rowsWith("m1").concat(rowsWith("m2"));
    expect(bodyRenders.get("m1")).toBe(1);
    write("brand new");
    await enter();
    await act(async () => sends()[0].ok(3));
    // The read lands with the same message objects (the read keeps what did not change) and a
    // new view built around them.
    rerender(tree([first, second, mine(3, "brand new", sends()[0].clientId)]));
    expect(rowsWith("m1").concat(rowsWith("m2"))).toEqual(nodes);
    for (const [i, el] of nodes.entries()) expect(rowsWith(`m${i + 1}`)[0]).toBe(el);
    expect(bodyRenders.get("m1")).toBe(1);
    expect(bodyRenders.get("m2")).toBe(1);
  });

  it("does not re-render a row when an agent's state or progress changes across a send", async () => {
    const first = msg(1);
    const second = msg(2);
    const { rerender } = render(tree([first, second], { sessions: [sessionRow("idle")] }));
    expect(bodyRenders.get("m1")).toBe(1);
    write("wake up");
    await enter();
    // The send wakes the agent: its state flips, and it reports progress.
    rerender(
      tree([first, second], {
        sessions: [sessionRow("running", { step: 1, total: 3, note: "reading" })],
      }),
    );
    await act(async () => sends()[0].ok(3));
    rerender(
      tree([first, second, mine(3, "wake up", sends()[0].clientId)], {
        sessions: [sessionRow("running", { step: 2, total: 3, note: "editing" })],
      }),
    );
    expect(bodyRenders.get("m1")).toBe(1);
    expect(bodyRenders.get("m2")).toBe(1);
  });

  it("does not re-render a row across a send when the person's pins are mounted", async () => {
    const first = msg(1);
    const second = msg(2);
    const { rerender } = render(tree([first, second], { pins: true }));
    expect(bodyRenders.get("m1")).toBe(1);
    write("with pins");
    await enter();
    await act(async () => sends()[0].ok(3));
    rerender(tree([first, second, mine(3, "with pins", sends()[0].clientId)], { pins: true }));
    expect(bodyRenders.get("m1")).toBe(1);
    expect(bodyRenders.get("m2")).toBe(1);
    expect(rowsWith("with pins")).toHaveLength(1);
  });

  it("keeps the agent's state dot current across a send while no row renders again", async () => {
    const first = msg(1);
    const second = msg(2);
    const dot = () => document.querySelector<HTMLElement>(".ibx-av .ibx-dot")!;
    const { rerender } = render(
      tree([first, second], { sessions: [sessionRow("idle")], avatars: true }),
    );
    const idle = dot().className;
    expect(bodyRenders.get("m1")).toBe(1);
    write("wake up");
    await enter();
    // The send wakes the agent: the dot follows, and no message row is drawn again for it.
    rerender(tree([first, second], { sessions: [sessionRow("running")], avatars: true }));
    expect(dot().className).not.toBe(idle);
    expect(bodyRenders.get("m1")).toBe(1);
    expect(bodyRenders.get("m2")).toBe(1);
  });
});
