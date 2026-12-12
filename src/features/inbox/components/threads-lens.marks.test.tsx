// SPDX-License-Identifier: MIT
/**
 * The Threads lens's conversation with a session marks what the person sends it Queued or
 * Delivered, as the agent chat does: the send itself pops no toast.
 */
import { describe, expect, it, vi } from "vitest";

import { render } from "@/test-utils";

import type { SessionListRow } from "@/tauri/commands";

import type { ConversationMessage } from "../api";
import { HUMAN, buildDirectory, roleSummaries } from "../model";
import { InboxViewProvider, type InboxView } from "./inbox-view-context";
import { ThreadsLens } from "./threads-lens";
import { markAtCursor, resetAtCursorForTests } from "@/features/presence/lib/at-cursor";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
const lead = vi.hoisted(() => ({ row: null as unknown }));
vi.mock("../hooks/use-inbox-sessions", async (original) => ({
  ...(await original<typeof import("../hooks/use-inbox-sessions")>()),
  useInboxSessionOf: () => lead.row,
}));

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
const mine = (id: number) => msg(id, { from: HUMAN, fromName: HUMAN, to: AGENT, toName: AGENT });
const session = (state: string, extra: object = {}) =>
  ({
    handle: AGENT,
    displayName: AGENT,
    state,
    role: null,
    launchedBy: null,
    unread: 0,
    oldestUnreadAt: null,
    ...extra,
  }) as unknown as SessionListRow;

function lens(messages: ConversationMessage[], row: SessionListRow) {
  lead.row = row;
  const dir = buildDirectory([row], messages, {});
  const view: InboxView = {
    me: HUMAN,
    dir,
    messages,
    roles: roleSummaries(dir, messages),
    held: [],
    fallbackTeam: null,
    source: "live",
    replyTo: () => {},
    goTo: () => {},
  };
  return (
    <InboxViewProvider value={view}>
      <ThreadsLens selected={AGENT} onSelect={() => {}} request={null} />
    </InboxViewProvider>
  );
}

const sendThenMark = (row: SessionListRow) => {
  const view = render(lens([msg(1)], row));
  expect(document.querySelector(".ibx-mark")).toBeNull();
  // The send lands on the next read.
  view.rerender(lens([msg(1), mine(2)], row));
  return document.querySelector(".ibx-mark");
};

describe("the Threads lens's Queued and Delivered marks", () => {
  it("marks a send to an idle agent Delivered", () => {
    expect(sendThenMark(session("idle"))).toHaveTextContent("Delivered");
  });

  it("marks a send to an agent on an offline machine Queued, saying when it is delivered", () => {
    const mark = sendThenMark(session("offline", { machine: "build-box", machineId: "box" }));
    expect(mark).toHaveTextContent("Queued");
    expect(mark).toHaveAttribute(
      "title",
      "Queued for worker-1. Delivered when build-box reconnects.",
    );
  });
});

describe("the Threads lens's at-the-cursor mark", () => {
  it("marks a message sent or read at an agent's cursor, and no other", () => {
    resetAtCursorForTests();
    markAtCursor({ org: "acme", team: "backend" }, 2);
    // Another team's message 1 is not this one.
    markAtCursor({ org: "acme", team: "other" }, 1);
    render(lens([msg(1), mine(2)], session("idle")));
    const marks = [...document.querySelectorAll('[data-mark="at-cursor"]')];
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent("at the cursor");
    expect(marks[0]!.closest("[data-mid]")?.textContent).toContain("m2");
    resetAtCursorForTests();
  });
});
