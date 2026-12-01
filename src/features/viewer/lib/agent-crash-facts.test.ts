// SPDX-License-Identifier: MIT
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { ConversationMessage } from "@/tauri/commands";

const inbox = vi.hoisted(() => ({
  messages: [] as unknown[],
  changed: [] as (() => void)[],
}));
vi.mock("@/features/inbox/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/inbox/api")>()),
  loadSessionInbox: async () => ({ dto: { messages: [...inbox.messages] }, source: "live" }),
}));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: async (_event: string, _scope: string, handler: () => void) => {
    inbox.changed.push(handler);
    return () => {};
  },
}));

import {
  CRASH_NOTICE_SENDER,
  crashNoticeTime,
  lastLinesOf,
  useCrashToldAt,
} from "./agent-crash-facts";

const SESSION = "tab-dev";
const LEAD = "lead-1";

const notice = (over: Partial<ConversationMessage> = {}) =>
  ({
    from: CRASH_NOTICE_SENDER,
    to: LEAD,
    createdAtMs: 2_000,
    onClick: { type: "goto-agent", agent_id: SESSION },
    ...over,
  }) as ConversationMessage;

describe("crashNoticeTime", () => {
  it("is when CodeSense told the lead about this session's crash", () => {
    expect(crashNoticeTime([notice()], { lead: LEAD, session: SESSION, sinceMs: 1_000 })).toBe(
      2_000,
    );
  });

  it("takes the newest notice since the crash", () => {
    const messages = [notice({ createdAtMs: 500 }), notice({ createdAtMs: 3_000 })];
    expect(crashNoticeTime(messages, { lead: LEAD, session: SESSION, sinceMs: 1_000 })).toBe(3_000);
  });

  it("two crashes of one session: the tile reads the notice of the crash it shows", () => {
    const first = notice({ createdAtMs: 1_500 });
    const second = notice({ createdAtMs: 4_500 });
    // The second crash before its notice lands: the first crash's notice is not this one's.
    expect(crashNoticeTime([first], { lead: LEAD, session: SESSION, sinceMs: 4_000 })).toBeNull();
    expect(crashNoticeTime([first, second], { lead: LEAD, session: SESSION, sinceMs: 4_000 })).toBe(
      4_500,
    );
  });

  it("ignores a notice from before this crash, about another agent, to someone else, or from an agent", () => {
    const messages = [
      notice({ createdAtMs: 500 }),
      notice({ onClick: { type: "goto-agent", agent_id: "tab-qa" } }),
      notice({ to: "human" }),
      notice({ from: "dev-1" }),
      notice({ onClick: { type: "show-message" } }),
    ];
    expect(crashNoticeTime(messages, { lead: LEAD, session: SESSION, sinceMs: 1_000 })).toBeNull();
  });

  it("accepts any notice time when the crash time is unknown", () => {
    expect(
      crashNoticeTime([notice({ createdAtMs: 5 })], {
        lead: LEAD,
        session: SESSION,
        sinceMs: null,
      }),
    ).toBe(5);
  });
});

describe("lastLinesOf", () => {
  it("keeps the last lines that say something, trimmed at the end", () => {
    expect(lastLinesOf("a\n\nb  \nc\n\n\n", 2)).toEqual(["b", "c"]);
    expect(lastLinesOf("", 5)).toEqual([]);
  });
});

describe("useCrashToldAt", () => {
  it("reads the notice when it lands after the tile shows the crash", async () => {
    inbox.messages = [];
    inbox.changed = [];
    const { result } = renderHook(() => useCrashToldAt(LEAD, SESSION, 1_000));
    await waitFor(() => expect(inbox.changed.length).toBeGreaterThan(0));
    expect(result.current).toBeNull();
    // The sweep sends the notice; the lead's inbox changes.
    inbox.messages = [notice({ createdAtMs: 2_000 })];
    act(() => {
      for (const changed of inbox.changed) changed();
    });
    await waitFor(() => expect(result.current).toBe(2_000));
  });

  it("is null with no lead", () => {
    const { result } = renderHook(() => useCrashToldAt(null, SESSION, 1_000));
    expect(result.current).toBeNull();
  });
});
