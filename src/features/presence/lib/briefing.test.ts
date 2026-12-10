// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { buildBriefing, LAST_EVENTS, RECAP_STEPS } from "./briefing";
import { presenceItemOf, type PresenceRow } from "./presence-item";
import { applyActionEvent, type PresenceBySession } from "./presence-model";
import type { AskUserRequest } from "@/shared/lib/managed-session";

const row = (over: Partial<PresenceRow> = {}): PresenceRow => ({
  handle: "team/mira",
  sessionId: "tab-1",
  avatar: null,
  agentRevision: null,
  displayName: "Mira",
  rowNames: undefined,
  effectiveStatus: "awaiting-answer",
  launcher: "team/atlas",
  startedWith: "Draft the venue email to Dana",
  ...over,
});

let presence: PresenceBySession = {};
for (let i = 0; i < 12; i++)
  presence = applyActionEvent(presence, {
    kind: "view-action",
    phase: "started",
    tile: "frame-1",
    app: "mail",
    what: `step-${i}`,
    why: `why ${i}`,
    by: { agent: "Mira", session: "tab-1" },
    at: i,
  });

const ask: AskUserRequest = {
  correlationId: "c1",
  sessionId: "tab-1",
  question: "Send the venue email to Dana now?",
  options: ["Keep the draft", "Send it"],
  optionDetails: [
    { label: "Keep the draft" },
    { label: "Send it", consequence: "Dana gets it now", next: "I file the thread" },
  ],
  summary: "The venue email is ready",
  recommendation: { option: "Send it", why: "She asked for it today" },
  evidence: [{ kind: "message", ref: "77", label: "Dana's ask" }],
  stakes: "external email",
};

describe("buildBriefing", () => {
  const progress = { phase: "dev" as const, step: 3, total: 4, note: "Venue email", atMs: 1 };
  const item = presenceItemOf({
    row: row(),
    presence: presence["tab-1"],
    progress,
    askedIn: 42,
    waiting: { kind: "question", question: ask.question },
  });
  const helper = presenceItemOf({
    row: row({
      handle: "team/bo",
      sessionId: "tab-2",
      displayName: "Bo",
      effectiveStatus: "running",
    }),
    presence: null,
  });

  it("joins the agent's ask with what CodeSense knows", () => {
    const b = buildBriefing({
      item,
      presence: presence["tab-1"],
      ask,
      progress,
      started: { text: "Draft the venue email to Dana", atMs: 1000 },
      helpers: [helper],
    });
    expect(b.summary).toBe("The venue email is ready");
    expect(b.ask).toEqual({ quote: "Draft the venue email to Dana", atMs: 1000, messageId: 42 });
    expect(b.steps).toMatchObject({ phase: "dev", step: { n: 3, of: 4 }, note: "Venue email" });
    expect(b.steps.helpers).toEqual([{ session: "tab-2", name: "Bo", state: "working" }]);
    expect(b.decision?.options).toEqual([
      { label: "Keep the draft", consequence: null, next: null, recommended: false },
      {
        label: "Send it",
        consequence: "Dana gets it now",
        next: "I file the thread",
        recommended: true,
      },
    ]);
    expect(b.decision?.recommendation?.why).toBe("She asked for it today");
    expect(b.evidence).toHaveLength(1);
    expect(b.events.map((e) => e.what)).toEqual(["step-10", "step-11"]);
    expect(b.events).toHaveLength(LAST_EVENTS);
    expect(b.recap).toHaveLength(RECAP_STEPS);
    expect(b.waiting?.reason).toBe("question");
  });

  it("leaves what nobody gave empty, never invented", () => {
    const old: AskUserRequest = {
      correlationId: "c2",
      sessionId: "tab-1",
      question: "OK?",
      options: ["Yes", "No"],
    };
    const bare = presenceItemOf({
      row: row({ startedWith: null, launcher: null }),
      presence: null,
    });
    const b = buildBriefing({ item: bare, presence: null, ask: old });
    expect(b.summary).toBeNull();
    expect(b.ask).toEqual({ quote: null, atMs: null, messageId: null });
    expect(b.steps).toEqual({ phase: null, step: null, note: null, helpers: [] });
    expect(b.decision?.recommendation).toBeNull();
    expect(b.decision?.options.every((o) => o.consequence === null && !o.recommended)).toBe(true);
    expect(b.evidence).toEqual([]);
    expect(b.events).toEqual([]);
  });

  it("has no decision for a wait with no question, such as a held send", () => {
    expect(buildBriefing({ item, presence: presence["tab-1"], ask: null }).decision).toBeNull();
  });
});
