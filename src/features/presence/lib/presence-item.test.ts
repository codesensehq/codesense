// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { presenceItemOf, roleKeyOf, type PresenceRow } from "./presence-item";
import { applyActionEvent } from "./presence-model";

const row = (over: Partial<PresenceRow> = {}): PresenceRow => ({
  handle: "team/mira",
  sessionId: "tab-1",
  avatar: null,
  agentRevision: null,
  displayName: "Mira",
  rowNames: undefined,
  effectiveStatus: "running",
  launcher: null,
  startedWith: "Draft the venue email",
  queueRole: null,
  ...over,
});

const acted = applyActionEvent(
  {},
  {
    kind: "app-verb",
    phase: "held",
    app: "mail",
    what: "send",
    why: "Sending the venue email to Dana",
    by: { agent: "Mira", session: "tab-1" },
    at: 5,
  },
)["tab-1"];

describe("presenceItemOf", () => {
  it("always has a persona with a name and a face, never bare initials", () => {
    const item = presenceItemOf({ row: row(), presence: null });
    expect(item.persona.name).toBe("Mira");
    expect(item.role).toBe("team/mira");
    expect(item.persona.face.kind).toBe("image");
  });

  it("keeps the persona apart from the agent that runs it", () => {
    const a = presenceItemOf({
      row: row({ agentRevision: "writer@3", displayName: "Mira" }),
      presence: null,
    });
    const b = presenceItemOf({
      row: row({
        agentRevision: "writer@3",
        displayName: "Bo",
        handle: "team/bo",
        sessionId: "tab-2",
      }),
      presence: null,
    });
    expect(a.agent.definition).toBe(b.agent.definition);
    expect(a.persona.name).not.toBe(b.persona.name);
  });

  it("carries the task, who asked, step N of M and why", () => {
    const item = presenceItemOf({
      row: row({ launcher: "team/atlas" }),
      presence: acted,
      progress: { phase: "dev", step: 2, total: 5, note: "Venue email for the offsite", atMs: 1 },
      askedIn: 77,
    });
    expect(item.context).toEqual({
      task: "Venue email for the offsite",
      askedBy: { kind: "agent", handle: "team/atlas", messageId: 77 },
      step: { n: 2, of: 5 },
      why: "Sending the venue email to Dana",
    });
  });

  it("falls back to the story, then how it was started, and the person as the asker", () => {
    expect(presenceItemOf({ row: row({ storyId: "S-1" }), presence: null }).context.task).toBe(
      "S-1",
    );
    const item = presenceItemOf({ row: row(), presence: null });
    expect(item.context.task).toBe("Draft the venue email");
    expect(item.context.askedBy).toEqual({ kind: "person", handle: null, messageId: null });
    expect(item.context.step).toBeNull();
  });

  it("says why it waits and what it is blocked on", () => {
    const item = presenceItemOf({
      row: row({ effectiveStatus: "awaiting-answer" }),
      presence: acted,
      waiting: { kind: "permission", question: "Send this to Dana?" },
      progress: { phase: "blocked", note: "Send this to Dana?", atMs: 1 },
    });
    expect(item.state).toBe("waiting");
    expect(item.waiting).toEqual({
      reason: "permission",
      text: "Send this to Dana?",
      blockedOn: { app: "mail", what: "send", why: "Sending the venue email to Dana" },
    });
  });

  it("shows a paused agent as paused, but never hides that it needs you", () => {
    const paused = { ...acted, paused: true };
    expect(presenceItemOf({ row: row(), presence: paused }).state).toBe("paused");
    expect(
      presenceItemOf({
        row: row({ effectiveStatus: "awaiting-answer" }),
        presence: paused,
        waiting: { kind: "question", question: null },
      }).state,
    ).toBe("waiting");
  });

  it("has no waiting block while working", () => {
    expect(presenceItemOf({ row: row(), presence: acted }).waiting).toBeNull();
  });
});

describe("roleKeyOf", () => {
  it("keys on the claimed role, else the tab's handle, never the session", () => {
    expect(roleKeyOf(row({ queueRole: "reviewer" }))).toBe("reviewer");
    expect(roleKeyOf(row({ sessionId: "tab-9" }))).toBe("team/mira");
    expect(roleKeyOf(row({ queueRole: "  " }))).toBe("team/mira");
  });
});
