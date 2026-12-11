// SPDX-License-Identifier: MIT
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/features/viewer/lib/cli-workspace/transport/terminal-launch-source";
import { resetPresenceControlsForTests, setHidden } from "../lib/presence-control";
import type { ActionEvent } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { usePresenceFollow } from "../lib/presence-follow";
import { aimAt, AgentCursors, reachMs } from "./agent-cursors";

/** The agents' chat threads, as their chat tabs read them (the bubble mirrors the latest). */
const chats = vi.hoisted(() => ({
  messages: [] as Array<{
    from: string;
    to: string | null;
    text: string;
    summary: string | null;
    createdAtMs: number;
  }>,
}));
/** The team's avatar packs: "pack:mira-photo" is Mira's own uploaded image. */
vi.mock("@/shared/hooks/use-avatar-packs", async (actual) => {
  const real = await actual<typeof import("@/shared/hooks/use-avatar-packs")>();
  const { BUILTIN_FACE_SOURCE } = await import("@/shared/lib/avatar-packs");
  const faces = {
    ...BUILTIN_FACE_SOURCE,
    resolve: (ref: string) =>
      ref === "pack:mira-photo" ? "https://faces.test/mira.png" : BUILTIN_FACE_SOURCE.resolve(ref),
  };
  return { ...real, useTeamFaces: () => faces };
});
vi.mock("@/features/inbox/hooks/use-agent-chat", () => ({
  useAgentChat: () => ({ messages: chats.messages, handle: "team/mira" }),
}));

const MIRA = {
  handle: "team/mira",
  sessionId: "tab-1",
  avatar: null,
  agentRevision: null,
  displayName: "Mira",
  rowNames: undefined,
  effectiveStatus: "running",
  needsYouKind: null,
  launcher: null,
  startedWith: "Tidy the offsite doc",
} as unknown as AgentSessionRow;

/** One tile group, `doc:a` shown and `app:b` (a frame) behind it, and the person's composer. */
function tiles() {
  document.body.innerHTML = `
    <div data-tile-body="doc:a" data-tile-shown="true">
      <div data-tile-frame="cell-1" class="cs-tile-frame">
        <div data-tile-bar>
          <div data-tile-tab="doc:a"><button role="tab" aria-selected="true">A</button></div>
          <div data-tile-tab="app:b"><button role="tab" aria-selected="false">B</button></div>
        </div>
        <div data-tile-content>text</div>
      </div>
    </div>
    <div data-tile-body="app:b" data-tile-shown="false">
      <div data-tile-frame="cell-1" class="cs-tile-frame"><iframe data-cs-frame-id="frame-9"></iframe></div>
    </div>
    <textarea id="composer"></textarea>`;
  return document.querySelector<HTMLElement>('[data-tile-body="doc:a"] [data-tile-frame]')!;
}

const step = (over: Partial<ActionEvent> = {}): ActionEvent => ({
  kind: "view-action",
  phase: "step",
  tile: "doc:a",
  what: "click",
  why: "Opening the venue thread",
  target: { ref: "e4", role: "button", name: "Send" },
  rect: { x: 100, y: 50, w: 120, h: 24 },
  by: { agent: "Mira", session: "tab-1" },
  at: Date.now(),
  ...over,
});

function setup(rows: AgentSessionRow[] = [MIRA]) {
  const frame = tiles();
  useAgentListProjectionStore.setState({ sessions: rows });
  render(<AgentCursors />);
  const send = (event: ActionEvent) =>
    act(() => usePresenceStore.getState().apply({ ...event, at: Date.now() }));
  return { frame, send };
}

/** The cursor and bubble, in the one layer over the window. */
const cursor = () => document.querySelector<HTMLElement>('[data-agent-cursor="tab-1"]');
const bubble = () => document.querySelector<HTMLElement>('[data-agent-bubble="tab-1"]');
const parked = () => cursor()!.hasAttribute("data-agent-parked");
/** Where the cursor lands on a step's target (the frame sits at 0,0 here). */
const landing = (rect = step().rect!, ref = "e4") => aimAt(rect, ref);
const at = (p: { x: number; y: number }) => `translate(${p.x}px, ${p.y}px)`;

/** Mira as a team worker, whose own tab (its home) is in the bar at 300,8. */
const WORKER = { ...MIRA, handle: "_worker/acme/default/mira" } as unknown as AgentSessionRow;
function withHome() {
  const bar = document.querySelector("[data-tile-bar]")!;
  bar.insertAdjacentHTML(
    "beforeend",
    '<div data-tile-tab="agent:acme:default/mira"><button role="tab">Mira</button></div>',
  );
  const pill = document.querySelector<HTMLElement>('[data-tile-tab="agent:acme:default/mira"]')!;
  pill.getBoundingClientRect = () =>
    ({ left: 300, top: 8, width: 90, height: 24, right: 390, bottom: 32, x: 300, y: 8 }) as DOMRect;
  return { x: 314, y: 22 };
}

beforeEach(() => {
  chats.messages = [];
  vi.useFakeTimers({ now: Date.parse("2026-12-10T09:05:07"), toFake: ["Date", "setInterval"] });
  usePresenceStore.setState({ bySession: {} });
  usePresenceFollow.setState({ session: null });
  resetPresenceControlsForTests();
});
afterEach(() => {
  vi.useRealTimers();
  useAgentListProjectionStore.setState({ sessions: null });
  document.body.innerHTML = "";
});

describe("an agent's cursor", () => {
  it("draws nothing until an agent acts", () => {
    setup();
    expect(cursor()).toBeNull();
  });

  it("goes to a driving agent's target, with its face and name, landing inside it, never on a corner", () => {
    const { send } = setup();
    send(step());
    const c = cursor()!;
    const p = landing();
    expect(c.style.transform).toBe(at(p));
    // Inside the middle of the 120 × 24 target at 100,50, never its corner.
    expect(p.x).toBeGreaterThan(100 + 120 * 0.3);
    expect(p.x).toBeLessThan(100 + 120 * 0.7);
    expect(p.y).toBeGreaterThan(50 + 24 * 0.35);
    expect(p.y).toBeLessThan(50 + 24 * 0.65);
    // The same target, the same spot.
    expect(landing()).toEqual(p);
    expect(c.textContent).toBe("Mira");
    expect(c.querySelector("svg")).not.toBeNull();
    expect(c.textContent).not.toContain("Opening");
    expect(c.closest(".cs-agent-float")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("moves at a person's pace: longer for a longer reach, and never faster than a hand", () => {
    expect(reachMs({ x: 0, y: 0 }, { x: 0, y: 0 })).toBe(280);
    const near = reachMs({ x: 0, y: 0 }, { x: 40, y: 0 });
    const far = reachMs({ x: 0, y: 0 }, { x: 900, y: 500 });
    expect(near).toBeGreaterThan(280);
    expect(far).toBeGreaterThan(near);
    expect(far).toBeLessThanOrEqual(1100);
    const { send } = setup();
    send(step());
    // Where it first appears, it is just there.
    expect(cursor()!.dataset.agentMoveMs).toBe("0");
    const next = { x: 900, y: 600, w: 40, h: 20 };
    send(step({ rect: next, target: { ref: "e9" } }));
    expect(cursor()!.dataset.agentMoveMs).toBe(String(reachMs(landing(), landing(next, "e9"))));
  });

  it("stays where it is while the agent scrolls: the page moves under it", () => {
    const { send } = setup();
    send(step());
    const before = cursor()!.style.transform;
    send(step({ what: "scroll", rect: { x: 100, y: -150, w: 120, h: 24 } }));
    expect(cursor()!.style.transform).toBe(before);
  });

  describe("on a scroll, as in a mail list", () => {
    const sized = (frame: HTMLElement) => {
      frame.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 600,
          height: 400,
          right: 600,
          bottom: 400,
          x: 0,
          y: 0,
        }) as DOMRect;
    };

    it("keeps its exact place, never going to the scroll container's rect, before or after", () => {
      const { frame, send } = setup();
      sized(frame);
      send(step());
      const before = cursor()!.style.transform;
      // The list's own box, the scroll's rect: its top edge is above the message the cursor is on.
      const list = { x: 0, y: 40, w: 600, h: 300 };
      send(step({ what: "scroll", rect: list, target: { ref: "list" } }));
      expect(cursor()!.style.transform).toBe(before);
      // The scroll ends with the list's rect still the latest: the cursor stays.
      send({ ...step({ rect: list, target: { ref: "list" } }), phase: "finished", what: "click" });
      expect(cursor()!.style.transform).toBe(before);
      // The next step names its own target, and the cursor goes there.
      send(step({ rect: { x: 200, y: 120, w: 80, h: 20 }, target: { ref: "e8" } }));
      expect(cursor()!.style.transform).toBe(at(landing({ x: 200, y: 120, w: 80, h: 20 }, "e8")));
    });

    it("keeps its place for a target out of the tile's view, and never leaves the tile", () => {
      const { frame, send } = setup();
      sized(frame);
      send(step());
      const before = cursor()!.style.transform;
      // Scrolled off the top of the tile.
      send(step({ rect: { x: 100, y: -300, w: 120, h: 24 }, target: { ref: "e2" } }));
      expect(cursor()!.style.transform).toBe(before);
      // On the tile's very edge: inside it, a few pixels in.
      send(step({ rect: { x: 596, y: 396, w: 4, h: 4 }, target: { ref: "e3" } }));
      const [x, y] = /translate\((\d+)px, (\d+)px\)/
        .exec(cursor()!.style.transform)!
        .slice(1)
        .map(Number);
      expect(x).toBeLessThanOrEqual(596);
      expect(y).toBeLessThanOrEqual(396);
    });
  });

  it("jumps when the person set Agent cursor: Jump, or under reduced motion", () => {
    const { send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    send(step({ rect: { x: 600, y: 300, w: 40, h: 20 }, target: { ref: "e7" } }));
    expect(cursor()!.dataset.agentMoveMs).toBe("0");
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
    const media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as unknown as MediaQueryList);
    send(step({ rect: { x: 100, y: 50, w: 120, h: 24 } }));
    expect(cursor()!.dataset.agentMoveMs).toBe("0");
    media.mockRestore();
  });

  it("never goes while the agent is online: done, it rests where it stopped, quieter", () => {
    const { send } = setup();
    send(step());
    expect(parked()).toBe(false);
    act(() => vi.advanceTimersByTime(2_100));
    expect(cursor()!.style.transform).toBe(at(landing()));
    expect(parked()).toBe(true);
    // Driving again wakes it.
    send(step());
    expect(parked()).toBe(false);
  });

  it("done, it glides home to the agent's own tab and rests there, still shown", () => {
    const { send } = setup([WORKER]);
    const home = withHome();
    send(step({ by: { agent: "_worker/acme/default/mira", session: "tab-1" } }));
    expect(cursor()!.style.transform).toBe(at(landing()));
    act(() => vi.advanceTimersByTime(2_100));
    expect(cursor()!.style.transform).toBe(at(home));
    expect(cursor()!.hasAttribute("data-agent-home")).toBe(true);
    expect(parked()).toBe(true);
    expect(cursor()!.dataset.agentMoveMs).toBe(String(reachMs(landing(), home)));
  });

  it("stays while the agent waits for the person or idles, however long", () => {
    const { send } = setup([
      { ...MIRA, effectiveStatus: "awaiting-answer" } as unknown as AgentSessionRow,
    ]);
    send(step());
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(parked()).toBe(true);
  });

  it("goes when the agent's session ends, and comes back with it", () => {
    const { send } = setup();
    send(step());
    act(() => vi.advanceTimersByTime(5_000));
    expect(cursor()).not.toBeNull();
    act(() =>
      useAgentListProjectionStore.setState({
        sessions: [{ ...MIRA, alive: false } as unknown as AgentSessionRow],
      }),
    );
    expect(cursor()).toBeNull();
    act(() => useAgentListProjectionStore.setState({ sessions: [MIRA] }));
    expect(cursor()).not.toBeNull();
    act(() => useAgentListProjectionStore.setState({ sessions: [] }));
    expect(cursor()).toBeNull();
  });

  it("draws a 22 px face by the cursor, and an agent's own image as its face everywhere (C13)", () => {
    const { send } = setup([{ ...MIRA, avatar: "pack:mira-photo" } as unknown as AgentSessionRow]);
    send(step());
    const face = cursor()!.querySelector<HTMLElement>(".cs-agent-tag .ag-face")!;
    expect(face.style.width).toBe("22px");
    expect(face.querySelector("img")?.getAttribute("src")).toBe("https://faces.test/mira.png");
    // The same image on the edge face, when it works elsewhere.
    send(step({ tile: "doc:elsewhere" }));
    expect(
      document.querySelector('[data-agent-dock="tab-1"] .ag-face img')?.getAttribute("src"),
    ).toBe("https://faces.test/mira.png");
  });

  it("an agent in a background tab shows its face on that tab's pill", () => {
    const { send } = setup();
    send(step({ tile: "frame-9" }));
    expect(document.querySelector('[data-tile-tab="app:b"] [data-agent-pill="tab-1"]')).not.toBe(
      null,
    );
    expect(document.querySelectorAll('[data-agent-pill="tab-1"]')).toHaveLength(1);
  });

  it("an agent at work in a workspace the person isn't viewing docks at the edge; a click follows it", () => {
    const { send } = setup();
    send(step({ tile: "doc:elsewhere" }));
    expect(cursor()).toBeNull();
    const dock = document.querySelector<HTMLElement>('[data-agent-dock="tab-1"]')!;
    expect(dock.getAttribute("aria-label")).toBe("Mira is working elsewhere. Follow Mira");
    fireEvent.click(dock);
    expect(usePresenceFollow.getState().session).toBe("tab-1");
  });

  it("a hidden agent draws nothing", () => {
    const { send } = setup();
    send(step());
    expect(cursor()).not.toBeNull();
    act(() => setHidden({ role: "team/mira" }, true));
    expect(cursor()).toBeNull();
    send(step({ tile: "frame-9" }));
    expect(document.querySelector('[data-agent-pill="tab-1"]')).toBeNull();
    send(step({ tile: "doc:elsewhere" }));
    expect(document.querySelector('[data-agent-dock="tab-1"]')).toBeNull();
  });

  it("an agent with no session row yet draws nothing", () => {
    const { send } = setup([]);
    send(step());
    expect(cursor()).toBeNull();
  });

  it("never takes the person's focus, scrolls or switches the tab while agents act", () => {
    const { frame, send } = setup();
    const composer = document.getElementById("composer") as HTMLTextAreaElement;
    composer.focus();
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    send(step());
    send(step({ rect: { x: 100, y: 900, w: 120, h: 24 } }));
    send(step({ tile: "frame-9" }));
    expect(document.activeElement).toBe(composer);
    expect(scrolled).not.toHaveBeenCalled();
    expect(frame.scrollTop).toBe(0);
    expect(
      document.querySelector('[data-tile-tab="doc:a"] [role="tab"]')!.getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      document.querySelector('[data-tile-body="doc:a"]')!.getAttribute("data-tile-shown"),
    ).toBe("true");
  });

  describe("the bubble", () => {
    const say = (text: string, when = Date.now()) =>
      act(() => {
        chats.messages = [
          ...chats.messages,
          { from: "team/mira", to: "human", text, summary: null, createdAtMs: when },
        ];
        // The thread re-reads on its change events; the clock's tick redraws.
        vi.advanceTimersByTime(0);
      });

    it("shows the agent's latest message once the cursor settles, never while it moves", () => {
      const { send } = setup();
      send(step());
      send(step({ rect: { x: 400, y: 200, w: 40, h: 20 }, target: { ref: "e5" } }));
      say("This paragraph sets the offsite dates.");
      send(step({ rect: { x: 400, y: 200, w: 40, h: 20 }, target: { ref: "e5" } }));
      // Still on its way: no bubble.
      expect(bubble()).toBeNull();
      act(() => vi.advanceTimersByTime(1_200));
      expect(bubble()?.textContent).toBe("This paragraph sets the offsite dates.");
      // It moves: the bubble goes at once.
      send(step({ rect: { x: 100, y: 50, w: 120, h: 24 } }));
      expect(bubble()).toBeNull();
    });

    it("keeps the cursor at its target a while for its message, then the bubble goes and it rests", () => {
      const { send } = setup();
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
      send(step());
      act(() => vi.advanceTimersByTime(1_500));
      say("Here: the venue line.");
      act(() => vi.advanceTimersByTime(1_000));
      expect(bubble()?.textContent).toBe("Here: the venue line.");
      expect(parked()).toBe(false);
      act(() => vi.advanceTimersByTime(8_000));
      expect(bubble()).toBeNull();
      expect(parked()).toBe(true);
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
    });

    it("stays inside a narrow tile: no wider than the tile allows, never past its right edge", () => {
      const { frame, send } = setup();
      frame.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: 200,
          height: 400,
          right: 200,
          bottom: 400,
          x: 0,
          y: 0,
        }) as DOMRect;
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
      send(step({ rect: { x: 150, y: 50, w: 40, h: 20 } }));
      say("A long note about the venue, the dates and who is coming along.");
      act(() => vi.advanceTimersByTime(600));
      const b = bubble()!;
      const left = parseFloat(b.style.left);
      const maxWidth = parseFloat(b.style.maxWidth);
      expect(left).toBeGreaterThanOrEqual(4);
      expect(left + maxWidth).toBeLessThanOrEqual(196);
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
    });

    it("a message from before its last step, or to someone else, never shows", () => {
      const { send } = setup();
      chats.messages = [
        { from: "team/mira", to: "human", text: "old news", summary: null, createdAtMs: 1 },
        {
          from: "team/mira",
          to: "team/bo",
          text: "to Bo",
          summary: null,
          createdAtMs: Date.now() + 1,
        },
      ];
      send(step());
      act(() => vi.advanceTimersByTime(600));
      expect(bubble()).toBeNull();
    });
  });
});
