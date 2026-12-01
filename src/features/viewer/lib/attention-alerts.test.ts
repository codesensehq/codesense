// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";

import {
  type AgentAlert,
  type AlertItem,
  alertLine,
  composeNotification,
  type MailAlert,
  type TerminalAlert,
  entryKey,
  planAlerts,
} from "./attention-alerts";

const item = (id: string, kind: TerminalAlert["kind"] = "permission"): TerminalAlert => ({
  sessionId: `sid-${id}`,
  teamKey: "acme:default",
  workspaceId: "w1",
  tabId: id,
  hidden: false,
  label: "SW-1",
  tabName: `Tab ${id}`,
  kind,
});
const mail = (id: string, from = "Lead", summary = `message ${id}`): MailAlert => ({
  kind: "mail",
  id,
  from,
  summary,
  open: () => {},
  openInbox: () => {},
});

describe("planAlerts — state entry × re-notify floor", () => {
  const A = item("a");
  const known = (...xs: AlertItem[]) => new Set(xs.map(entryKey));

  it.each<[string, Set<string>, TerminalAlert[], Set<string>, string[]]>([
    ["new entry → fresh", known(), [A], new Set(), ["sid-a:permission"]],
    ["same entry again (a status tick) → nothing", known(A), [A], new Set(), []],
    ["re-entry notified too recently (a flapping tab) → absorbed", known(), [A], known(A), []],
    [
      "same tab, different state → a new entry",
      known(A),
      [item("a", "question")],
      new Set(),
      ["sid-a:question"],
    ],
  ])("%s", (_label, k, items, recentlyNotified, fresh) => {
    const out = planAlerts(k, items, recentlyNotified);
    expect(out.fresh.map(entryKey)).toEqual(fresh);
    expect([...out.known]).toEqual(items.map(entryKey));
  });

  it("an entry that resolves is forgotten, so re-entering it is considered again", () => {
    const left = planAlerts(known(A), []);
    expect(left.known.size).toBe(0);
    const back = planAlerts(left.known, [A]);
    expect(back.fresh).toEqual([A]);
  });
});

describe("composeNotification", () => {
  it("one tab: where, and the state in words", () => {
    expect(composeNotification([item("a")])).toEqual({
      title: "SW-1 · Tab a needs your permission",
      body: "The agent is waiting for you to approve a step.",
    });
    expect(composeNotification([{ ...item("a", "question"), detail: "Merge now?" }])).toEqual({
      title: "SW-1 · Tab a has a question for you",
      body: "“Merge now?”",
    });
    expect(composeNotification([item("a", "question")]).body).toBe(
      "The agent is waiting for your answer.",
    );
    expect(composeNotification([mail("1", "Planner", "Review the plan")])).toEqual({
      title: "Planner",
      body: "Review the plan",
    });
  });

  it("truncates a long question to about 80 characters", () => {
    const { body } = composeNotification([
      { ...item("a", "question"), detail: `${"x".repeat(200)}` },
    ]);
    expect(body).toBe(`“${"x".repeat(79)}…”`);
  });

  it("a burst collapses into one summary", () => {
    const out = composeNotification([
      item("a"),
      item("b", "question"),
      item("c", "question"),
      item("d"),
    ]);
    expect(out).toEqual({
      title: "4 agents need you",
      body: [
        "SW-1 · Tab a needs your permission",
        "SW-1 · Tab b has a question for you",
        "SW-1 · Tab c has a question for you",
        "+1 more",
      ].join("\n"),
    });
    expect(composeNotification([item("a"), mail("2")]).title).toBe("2 items need you");
  });
});

describe("an agent with no tab", () => {
  const remote: AgentAlert = {
    kind: "permission",
    sessionId: "sid-r",
    label: "Reviewer",
    agent: {
      handle: "reviewer",
      sessionId: "sid-r",
      kind: "agent",
      alive: true,
      backgrounded: false,
      startedWith: null,
      startedAtMs: null,
      launcher: null,
      lastOutputMs: null,
    },
  };

  it("names a tabless agent by itself, and shares its entry with its tab", () => {
    expect(alertLine(remote)).toBe("Reviewer needs your permission");
    expect(entryKey(remote)).toBe(entryKey({ ...item("r"), sessionId: "sid-r" }));
  });

  it("words a startup screen as waiting, with the agent named", () => {
    expect(alertLine({ ...remote, kind: "startup" })).toBe(
      "Reviewer is waiting on a startup screen",
    );
  });
});

describe("needs-you mail", () => {
  it("each message is its own entry, apart from any session's", () => {
    expect(entryKey(mail("acme/default#7"))).toBe("mail:acme/default#7");
    expect(entryKey(mail("acme/default#7"))).not.toBe(entryKey(mail("acme/other#7")));
  });

  it("one message: its sender, then its summary", () => {
    expect(alertLine(mail("1", "Lead", "Pick a plan"))).toBe("Lead: Pick a plan");
    expect(composeNotification([mail("1", "Lead", "Pick a plan")])).toEqual({
      title: "Lead",
      body: "Pick a plan",
    });
  });

  it("one message's body is clipped like a summary line, and never empty", () => {
    expect(composeNotification([mail("1", "Lead", "y".repeat(200))]).body).toBe(
      `${"y".repeat(79)}…`,
    );
    expect(composeNotification([mail("1", "Lead", "  ")])).toEqual({
      title: "Lead",
      body: "Sent you a message",
    });
    expect(alertLine(mail("1", "Lead", ""))).toBe("Lead: Sent you a message");
  });

  it("a burst of messages is one notification: N messages need you", () => {
    expect(
      composeNotification([mail("1", "Lead", "Pick a plan"), mail("2", "Reviewer", "Approve?")]),
    ).toEqual({
      title: "2 messages need you",
      body: ["Lead: Pick a plan", "Reviewer: Approve?"].join("\n"),
    });
  });
});
