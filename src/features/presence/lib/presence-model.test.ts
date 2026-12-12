// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import {
  applyActionEvent,
  doneCardExpired,
  DONE_ELSEWHERE_MS,
  presenceStateOf,
  PRESENCE_LOG_MAX,
  type ActionEvent,
  type PresenceBySession,
} from "./presence-model";
import { usePresenceStore } from "./presence-store";

const by = { agent: "Mira", session: "tab-1" };
const view = (over: Partial<ActionEvent> = {}): ActionEvent => ({
  kind: "view-action",
  phase: "started",
  tile: "frame-1",
  app: "mail",
  target: { file: "tiles/inbox.html", ref: "e14", role: "button", name: "Compose" },
  what: "click",
  why: "Opening a reply to Dana",
  by,
  at: 100,
  ...over,
});

describe("applyActionEvent", () => {
  it("ignores an event with no agent: the person's own", () => {
    const empty: PresenceBySession = {};
    expect(applyActionEvent(empty, view({ by: undefined }))).toBe(empty);
  });

  it("keeps where the agent acts, what and why", () => {
    const p = applyActionEvent({}, view())["tab-1"];
    expect(p).toMatchObject({
      agent: "Mira",
      tile: "frame-1",
      app: "mail",
      what: "click",
      why: "Opening a reply to Dana",
      at: 100,
    });
    expect(p.target).toMatchObject({ ref: "e14", name: "Compose" });
  });

  it("folds a finished into its started step, with the outcome", () => {
    let s = applyActionEvent({}, view());
    s = applyActionEvent(s, view({ phase: "finished", ok: true, at: 140 }));
    expect(s["tab-1"].log).toEqual([
      expect.objectContaining({ phase: "finished", ok: true, at: 140, what: "click" }),
    ]);
  });

  it("keeps the tile and why across a verb event that has none", () => {
    let s = applyActionEvent({}, view());
    s = applyActionEvent(s, {
      kind: "app-verb",
      phase: "sent",
      app: "mail",
      target: { args: ["to", "subject"] },
      what: "draft",
      why: null,
      by,
      at: 200,
    });
    expect(s["tab-1"]).toMatchObject({
      tile: "frame-1",
      what: "draft",
      why: "Opening a reply to Dana",
    });
    expect(s["tab-1"].log.map((step) => step.kind)).toEqual(["view-action", "app-verb"]);
  });

  it("moves the agent on a driver step without logging it", () => {
    let s = applyActionEvent({}, view());
    s = applyActionEvent(s, view({ phase: "step", rect: { x: 4, y: 8, w: 60, h: 20 }, at: 120 }));
    expect(s["tab-1"].rect).toEqual({ x: 4, y: 8, w: 60, h: 20 });
    expect(s["tab-1"].log).toHaveLength(1);
    s = applyActionEvent(s, view({ phase: "finished", ok: true, at: 140 }));
    expect(s["tab-1"].log).toEqual([expect.objectContaining({ phase: "finished", ok: true })]);
    expect(s["tab-1"].rect).toEqual({ x: 4, y: 8, w: 60, h: 20 });
    s = applyActionEvent(s, view({ tile: "frame-2", at: 150 }));
    expect(s["tab-1"].rect).toBeNull();
  });

  it("marks a paused agent without moving it or logging", () => {
    let s = applyActionEvent({}, view());
    s = applyActionEvent(s, { kind: "view-action", phase: "paused", by, at: 130 });
    expect(s["tab-1"]).toMatchObject({ paused: true, tile: "frame-1", what: "click" });
    expect(s["tab-1"].log).toHaveLength(1);
    s = applyActionEvent(s, { kind: "view-action", phase: "resumed", by, at: 140 });
    expect(s["tab-1"].paused).toBe(false);
    const none = {};
    expect(applyActionEvent(none, { kind: "view-action", phase: "paused", by, at: 1 })).toBe(none);
  });

  it("keeps agents apart and caps each log", () => {
    let s: PresenceBySession = {};
    for (let i = 0; i < PRESENCE_LOG_MAX + 5; i++)
      s = applyActionEvent(s, view({ what: `op-${i}`, at: i }));
    s = applyActionEvent(s, view({ by: { agent: "Bo", session: "tab-2" } }));
    expect(s["tab-1"].log).toHaveLength(PRESENCE_LOG_MAX);
    expect(s["tab-1"].log[0].what).toBe("op-5");
    expect(s["tab-2"].agent).toBe("Bo");
  });
});

describe("presenceStateOf", () => {
  it("maps session status and the needs-you set to the presence marks", () => {
    expect(presenceStateOf("running", false)).toBe("working");
    expect(presenceStateOf("tool-running", false)).toBe("working");
    expect(presenceStateOf("thinking", false)).toBe("thinking");
    expect(presenceStateOf("awaiting-answer", true)).toBe("waiting");
    expect(presenceStateOf("running", true)).toBe("waiting");
    expect(presenceStateOf("completed", false)).toBe("done");
    expect(presenceStateOf("crashed", true)).toBe("stuck");
    expect(presenceStateOf("stalled", false)).toBe("stuck");
    expect(presenceStateOf("idle", false)).toBe("idle");
    expect(presenceStateOf(undefined, false)).toBe("idle");
  });
});

describe("doneCardExpired", () => {
  it("stays while the person is in the agent's tile, and until 30 s elsewhere", () => {
    expect(doneCardExpired({ acked: false, elsewhereSince: null, now: 1e9 })).toBe(false);
    expect(doneCardExpired({ acked: false, elsewhereSince: 0, now: DONE_ELSEWHERE_MS - 1 })).toBe(
      false,
    );
    expect(doneCardExpired({ acked: false, elsewhereSince: 0, now: DONE_ELSEWHERE_MS })).toBe(true);
    expect(doneCardExpired({ acked: true, elsewhereSince: null, now: 0 })).toBe(true);
  });
});

describe("usePresenceStore", () => {
  it("applies events and forgets a session", () => {
    const store = usePresenceStore.getState();
    store.apply(view());
    const before = usePresenceStore.getState().bySession;
    store.apply(view({ by: undefined }));
    expect(usePresenceStore.getState().bySession).toBe(before);
    store.forget("tab-1");
    expect(usePresenceStore.getState().bySession).toEqual({});
  });
});
