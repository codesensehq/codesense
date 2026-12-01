// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import type { ConversationMessage } from "@/tauri/commands";

import { CRASH_NOTICE_SENDER, crashNoticeTime, lastLinesOf } from "./agent-crash-facts";

const SESSION = "tab-dev";
const LEAD = "_worker/acme/delivery/story-lead";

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

  it("ignores a notice from before this crash, about another agent, to someone else, or from an agent", () => {
    const messages = [
      notice({ createdAtMs: 500 }),
      notice({ onClick: { type: "goto-agent", agent_id: "tab-qa" } }),
      notice({ to: "human" }),
      notice({ from: "_worker/acme/delivery/dev" }),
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
