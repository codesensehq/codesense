// SPDX-License-Identifier: MIT
import { act, cleanup, fireEvent, render, within } from "@/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/features/viewer/lib/cli-workspace/transport/terminal-launch-source";
import {
  applyPresentSnapshot,
  resetPresenceControlsForTests,
  setHidden,
} from "../lib/presence-control";
import type { ActionEvent } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { usePresenceFollow } from "../lib/presence-follow";
import { awaitArrival, resetArrivalsForTests } from "../lib/cursor-arrivals";
import { CURSOR_CHAT_SWITCHES, resetCursorChatsForTests } from "../lib/cursor-chat-open";
import { usePresenceLanding } from "../lib/presence-go-to";
import TILE_ACT_STARTED from "../lib/fixtures/tile-act-started.json";
import { aimAt, AgentCursors, reachMs, resetCursorSpotsForTests } from "./agent-cursors";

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
/** What the Browser tabs' overlays are told to draw: (tile, session, view or null). */
const pointer = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}));
const pauses = vi.hoisted(() => ({
  pause: vi.fn(async () => true),
  resume: vi.fn(async () => true),
}));
vi.mock("@/tauri/commands", async (actual) => ({
  ...(await actual<typeof import("@/tauri/commands")>()),
  presencePause: pauses.pause,
  presenceResume: pauses.resume,
  browserPointer: pointer,
  browserCursorArrived: vi.fn(async () => {}),
  markInboxMessageRead: vi.fn(async () => {}),
}));
vi.mock("@/features/inbox/hooks/use-agent-chat", () => ({
  useAgentChat: () => ({
    messages: chats.messages,
    row: null,
    handle: "team/mira",
    anchor: "team/mira",
    chatKey: "team/mira",
    threadKey: "team/mira",
    sendTo: "team/mira",
    team: null,
    home: null,
    data: {},
    source: "live",
    roles: [],
    roleSessions: [],
    dir: new Map(),
    teamMessages: [],
    conversation: chats.messages
      .filter((m) => m.to === "human")
      .map((m, i) => ({ ...m, id: i + 1, team: { org: "o", team: "t" }, unread: false })),
  }),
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

/** The cursor, and the collapsed chat beside it (its latest line), over the window. */
const cursor = () => document.querySelector<HTMLElement>('[data-agent-cursor="tab-1"]');
const chatBox = () =>
  document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]:not([data-open])');
const bubble = () => {
  const line = chatBox()?.querySelector<HTMLElement>(".m.ag");
  return line ? { textContent: line.firstChild?.textContent ?? "" } : null;
};
const parked = () => cursor()!.hasAttribute("data-agent-parked");
/** Where the cursor lands on a step's target (the frame sits at 0,0 here). */
const landing = (rect = step().rect!) => aimAt(rect);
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

/** A Browser tab beside them: its tab bar and address row, then its page (the stage) 80 px down. */
function browserTile() {
  document.body.insertAdjacentHTML(
    "beforeend",
    `<div data-tile-body="browser:t1" data-tile-shown="true">
      <div data-tile-frame="cell-2" class="cs-tile-frame">
        <div data-tile-bar><div data-tile-tab="browser:t1"><button role="tab" aria-selected="true">Videos</button></div></div>
        <div>address row</div>
        <div data-browser-stage=""></div>
      </div>
    </div>`,
  );
  const body = document.querySelector<HTMLElement>('[data-tile-body="browser:t1"]')!;
  body.querySelector<HTMLElement>("[data-tile-frame]")!.getBoundingClientRect = () =>
    new DOMRect(0, 0, 800, 600);
  body.querySelector<HTMLElement>("[data-browser-stage]")!.getBoundingClientRect = () =>
    new DOMRect(0, 80, 800, 520);
}
const lastPointer = () => pointer.mock.calls.at(-1);

/** The engine's present set: `roles` use the person's apps, faces shown. */
function present(roles: string[]) {
  applyPresentSnapshot({
    byRole: Object.fromEntries(roles.map((role) => [role, { present: true, hidden: false }])),
  });
}

beforeEach(() => {
  pointer.mockClear();
  chats.messages = [];
  vi.useFakeTimers({
    now: Date.parse("2026-12-10T09:05:07"),
    toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
  });
  usePresenceStore.setState({ bySession: {} });
  usePresenceFollow.setState({ session: null });
  resetPresenceControlsForTests();
  // Mira (by her handle or as a team worker) uses the person's apps: presence draws her in full.
  present(["team/mira", "_worker/acme/default/mira"]);
  resetArrivalsForTests();
  resetCursorChatsForTests();
  resetCursorSpotsForTests();
  usePresenceLanding.setState({ session: null, at: 0 });
});
afterEach(() => {
  // Unmount first: a cursor fading out is portalled into the body this clears.
  cleanup();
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
    expect(cursor()!.dataset.agentMoveMs).toBe(String(reachMs(landing(), landing(next))));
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
      expect(cursor()!.style.transform).toBe(at(landing({ x: 200, y: 120, w: 80, h: 20 })));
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

  it("an agent that opens a file comes in at the tile's corner, not docked at the edge", () => {
    const { frame, send } = setup();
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
    // tile_open's step: the tile, no target and no box in it yet.
    send({
      ...step({ what: "open", target: undefined, rect: undefined }),
      phase: "finished",
      ok: true,
    });
    expect(cursor()).not.toBeNull();
    expect(cursor()!.style.transform).toBe(at({ x: 24, y: 24 }));
    expect(document.querySelector('[data-agent-dock="tab-1"]')).toBeNull();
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

  it("an agent at work in a workspace the person isn't viewing docks at the edge; a click opens its chat, which offers Follow", () => {
    const { send } = setup();
    send(step({ tile: "doc:elsewhere" }));
    expect(cursor()).toBeNull();
    const dock = document.querySelector<HTMLElement>('[data-agent-dock="tab-1"]')!;
    expect(dock.getAttribute("aria-label")).toBe("Mira is working elsewhere. Chat with Mira");
    fireEvent.click(dock);
    const chat = document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"][data-open]')!;
    expect(chat).not.toBeNull();
    fireEvent.click(within(chat).getByRole("button", { name: "Follow" }));
    expect(usePresenceFollow.getState().session).toBe("tab-1");
  });

  it("with the edge face set to follow (D73), a click on it follows the agent", () => {
    CURSOR_CHAT_SWITCHES.edgeFaceOpensChat = false;
    try {
      const { send } = setup();
      send(step({ tile: "doc:elsewhere" }));
      const dock = document.querySelector<HTMLElement>('[data-agent-dock="tab-1"]')!;
      expect(dock.getAttribute("aria-label")).toBe("Mira is working elsewhere. Follow Mira");
      fireEvent.click(dock);
      expect(usePresenceFollow.getState().session).toBe("tab-1");
      expect(document.querySelector('[data-cursor-chat="tab-1"]')).toBeNull();
    } finally {
      CURSOR_CHAT_SWITCHES.edgeFaceOpensChat = true;
    }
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

  it("follows tile_act: the event the engine sends as an act starts brings the present agent's cursor to its tile", () => {
    const { send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    // The engine's own event (its shape is checked against `generic_event` in drive_tests.rs).
    send(TILE_ACT_STARTED as ActionEvent);
    act(() => vi.advanceTimersByTime(600));
    expect(cursor()).not.toBeNull();
    expect(cursor()!.style.transform).not.toBe("");
    // Taken back, the same event draws no cursor.
    act(() => present([]));
    act(() => vi.advanceTimersByTime(1_000));
    send(TILE_ACT_STARTED as ActionEvent);
    act(() => vi.advanceTimersByTime(600));
    expect(cursor()).toBeNull();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("an agent the person has not let use their apps draws no cursor, even as it acts", () => {
    present([]);
    const { send } = setup();
    send(step());
    expect(cursor()).toBeNull();
    expect(document.querySelector('[data-agent-dock="tab-1"]')).toBeNull();
    // Let in, its next step draws it.
    act(() => present(["team/mira"]));
    send(step());
    expect(cursor()).not.toBeNull();
  });

  it("taken back, its cursor fades out in place, then is gone", () => {
    const { send } = setup();
    send(step());
    expect(cursor()).not.toBeNull();
    // The engine's answer to "Take it back": Mira is no longer present.
    act(() => present([]));
    const leaving = () => document.querySelector('[data-agent-leaving="tab-1"]');
    expect(cursor()).toBeNull();
    expect(leaving()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1_000));
    expect(leaving()).toBeNull();
    // Taken back, its next step draws nothing over the tile.
    send(step());
    expect(cursor()).toBeNull();
  });

  it("at rest, costs nothing: no clock ticks and no layout is read until something changes", () => {
    const { send } = setup();
    send(step());
    // It acts, then rests past the idle time; its own timer fades it.
    act(() => vi.advanceTimersByTime(12_000));
    act(() => vi.advanceTimersByTime(1_000));
    expect(cursor()).not.toBeNull();
    const reads = vi.spyOn(Element.prototype, "getBoundingClientRect");
    // Half a minute at rest, a second at a time as the window lives it: nothing is measured.
    for (let i = 0; i < 30; i++) act(() => vi.advanceTimersByTime(1_000));
    expect(reads).not.toHaveBeenCalled();
    reads.mockRestore();
    // Its next step wakes it again.
    send(step());
    expect(cursor()!.hasAttribute("data-agent-faded")).toBe(false);
  });

  it("draws one cursor per session: an ended session's presence never joins the agent's next", () => {
    present(["Mira"]);
    setup([{ ...MIRA, handle: "Mira" } as unknown as AgentSessionRow]);
    act(() => {
      usePresenceStore.getState().apply({ ...step(), by: { agent: "Mira", session: "tab-0" } });
      usePresenceStore.getState().apply(step());
    });
    expect(document.querySelectorAll("[data-agent-cursor]")).toHaveLength(1);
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

    it("stays whole in the window: near its right and bottom edges it slides left and flips above", () => {
      const { frame, send } = setup();
      const W = window.innerWidth;
      const H = window.innerHeight;
      frame.getBoundingClientRect = () =>
        ({
          left: 0,
          top: 0,
          width: W,
          height: H,
          right: W,
          bottom: H,
          x: 0,
          y: 0,
        }) as DOMRect;
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
      send(step({ rect: { x: W - 30, y: H - 30, w: 20, h: 20 } }));
      say("A long note about the venue, the dates and who is coming along.");
      // happy-dom draws no layout: the bubble measures as the app draws it.
      const isBubble = (el: HTMLElement) => el.classList.contains("cs-cursor-chat");
      const width = vi
        .spyOn(HTMLElement.prototype, "offsetWidth", "get")
        .mockImplementation(function (this: HTMLElement) {
          return isBubble(this) ? 240 : 0;
        });
      const height = vi
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockImplementation(function (this: HTMLElement) {
          return isBubble(this) ? 70 : 0;
        });
      act(() => vi.advanceTimersByTime(600));
      const b = chatBox()!;
      width.mockRestore();
      height.mockRestore();
      const left = parseFloat(b.style.left);
      const top = parseFloat(b.style.top);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + 240).toBeLessThanOrEqual(W - 8);
      expect(top + 70).toBeLessThanOrEqual(H - 8);
      expect(b.dataset.flipped).toBe("true");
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

describe("one cursor per agent per tile, parked between steps", () => {
  const PAGE_RECT = { x: 100, y: 20, w: 120, h: 24 };

  it("over a Browser tab's page there is one cursor: the tab draws it, at the page's own point", async () => {
    const { send } = setup();
    browserTile();
    send(step({ tile: "browser:t1", rect: PAGE_RECT }));
    await act(async () => {});
    const aim = aimAt(PAGE_RECT);
    // The web cursor keeps its place on the page (below the tab bar and address row), never seen.
    expect(cursor()!.style.transform).toBe(at({ x: aim.x, y: 80 + aim.y }));
    expect(cursor()!.hasAttribute("data-agent-mirrored")).toBe(true);
    // The tab's overlay draws it at the same point, relative to the page.
    expect(lastPointer()![0]).toBe("browser:t1");
    expect(lastPointer()![2]).toMatchObject({ x: Math.round(aim.x), y: Math.round(aim.y) });
  });

  it("parks where it stopped for as long as the agent is online: no timer, never travelling home", () => {
    const { send } = setup([WORKER]);
    withHome();
    send(step({ by: { agent: "_worker/acme/default/mira", session: "tab-1" } }));
    act(() => vi.advanceTimersByTime(60 * 60_000));
    expect(cursor()!.style.transform).toBe(at(landing()));
    expect(parked()).toBe(true);
    expect(cursor()!.hasAttribute("data-agent-home")).toBe(false);
  });

  it("its presence there ending, it fades out in place; coming back it fades in there, then glides on", () => {
    const { send } = setup();
    send(step());
    act(() => vi.advanceTimersByTime(600));
    const body = document.querySelector<HTMLElement>('[data-tile-body="doc:a"]')!;
    // The tile hides (another tab shown): the cursor fades out exactly where it was.
    act(() => {
      body.dataset.tileShown = "false";
      vi.advanceTimersByTime(500);
    });
    expect(cursor()).toBeNull();
    const leaving = document.querySelector<HTMLElement>('[data-agent-leaving="tab-1"]')!;
    expect(leaving.style.transform).toBe(at(landing()));
    act(() => vi.advanceTimersByTime(1_000));
    expect(document.querySelector('[data-agent-leaving="tab-1"]')).toBeNull();
    // Shown again, and the agent acts elsewhere in it: it fades in at its old spot first ...
    const next = { x: 300, y: 200, w: 80, h: 20 };
    act(() => {
      body.dataset.tileShown = "true";
      vi.advanceTimersByTime(500);
    });
    send(step({ rect: next }));
    expect(cursor()!.hasAttribute("data-agent-appearing")).toBe(true);
    expect(cursor()!.style.transform).toBe(at(landing()));
    // ... then glides to the new target from there.
    act(() => vi.advanceTimersByTime(1_000));
    expect(cursor()!.hasAttribute("data-agent-appearing")).toBe(false);
    expect(cursor()!.style.transform).toBe(at(landing(next)));
    expect(cursor()!.dataset.agentMoveMs).toBe(String(reachMs(landing(), landing(next))));
  });

  it("its session ending, it fades out where it was", () => {
    const { send } = setup();
    send(step());
    act(() => vi.advanceTimersByTime(600));
    act(() => useAgentListProjectionStore.setState({ sessions: [] }));
    expect(cursor()).toBeNull();
    expect(
      document.querySelector<HTMLElement>('[data-agent-leaving="tab-1"]')!.style.transform,
    ).toBe(at(landing()));
  });

  it("stays drawn over the page after a click that navigates: parked, not faded, never taken off", async () => {
    const { send } = setup();
    browserTile();
    send(step({ tile: "browser:t1", rect: PAGE_RECT }));
    await act(async () => {});
    // The click loaded another page; the agent hasn't acted since.
    act(() => vi.advanceTimersByTime(20_000));
    await act(async () => {});
    expect(cursor()!.hasAttribute("data-agent-idle")).toBe(false);
    expect(lastPointer()![2]).toMatchObject({ faded: false });
    expect(pointer.mock.calls.some((c) => c[2] === null)).toBe(false);
  });
});

describe("a cursor pinned to its tile", () => {
  it("never stays over another tile when its own is hidden behind an expanded group", () => {
    const { send } = setup();
    send(step());
    expect(cursor()).not.toBeNull();
    // Another group expands: the host keeps Mira's tile mounted, hidden.
    act(() => {
      document.querySelector<HTMLElement>('[data-tile-body="doc:a"]')!.dataset.tileShown = "false";
      vi.advanceTimersByTime(600);
    });
    expect(cursor()).toBeNull();
    // Its own tab's pill is hidden with it: its face docks at the edge.
    expect(document.querySelector('[data-agent-dock="tab-1"]')).not.toBeNull();
    // Restored: the cursor is back at its live target.
    act(() => {
      document.querySelector<HTMLElement>('[data-tile-body="doc:a"]')!.dataset.tileShown = "true";
      vi.advanceTimersByTime(600);
    });
    expect(cursor()!.style.transform).toBe(at(landing()));
  });

  it("a click presses at the tip once there: a ring centred on the tip's pixel", () => {
    const { send } = setup();
    send(step({ step: "moving" } as Partial<ActionEvent>));
    expect(document.querySelector("[data-agent-press]")).toBeNull();
    send(step({ step: "acting" } as Partial<ActionEvent>));
    const ring = cursor()!.querySelector<HTMLElement>("[data-agent-press]");
    expect(ring).not.toBeNull();
    // The ring is a child of the cursor, whose origin is the tip.
    expect(ring!.classList.contains("cs-agent-press")).toBe(true);
    expect(cursor()!.querySelector(".cs-agent-pressing")).not.toBeNull();
  });

  it("reports when it reached a step's target, which the tile's click waits for", async () => {
    const { send } = setup();
    const since = Date.now();
    let arrived = false;
    void awaitArrival("tab-1", since, 60_000).then(() => (arrived = true));
    send(step());
    await act(async () => {});
    expect(arrived).toBe(true);
  });

  it("a step measured again only moves the cursor along, never as a new step", () => {
    const { send } = setup();
    send(step());
    const before = usePresenceStore.getState().bySession["tab-1"]!.at;
    act(() => vi.advanceTimersByTime(500));
    send(step({ rect: { x: 100, y: 90, w: 120, h: 24 }, follow: true } as Partial<ActionEvent>));
    const now = usePresenceStore.getState().bySession["tab-1"]!;
    expect(now.at).toBe(before);
    expect(now.rect).toEqual({ x: 100, y: 90, w: 120, h: 24 });
  });
});

describe("the chat docked at the cursor, opened from a face, and Pause", () => {
  const say = (text: string) =>
    act(() => {
      chats.messages = [
        ...chats.messages,
        { from: "team/mira", to: "human", text, summary: null, createdAtMs: Date.now() },
      ];
      vi.advanceTimersByTime(0);
    });
  const openChat = () =>
    document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"][data-open]');

  /** Opens Mira's chat from its bubble, as a click does. */
  const openFromBubble = (send: (e: ActionEvent) => void) => {
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    say("Here: the venue line.");
    act(() => vi.advanceTimersByTime(600));
    fireEvent.click(document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!);
    return openChat()!;
  };
  const dragBy = (handle: HTMLElement, dx: number, dy: number) => {
    fireEvent.pointerDown(handle, { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerMove(window, { clientX: 100 + dx, clientY: 100 + dy });
    fireEvent.pointerUp(window, { clientX: 100 + dx, clientY: 100 + dy });
  };

  it("drags by its header, keeps its tether, and reopens where it was left", () => {
    const { send } = setup();
    const chat = openFromBubble(send);
    const head = chat.querySelector<HTMLElement>("[data-drag-handle]")!;
    const start = { left: parseFloat(chat.style.left), top: parseFloat(chat.style.top) };
    dragBy(head, 120, 60);
    expect([parseFloat(openChat()!.style.left), parseFloat(openChat()!.style.top)]).toEqual([
      start.left + 120,
      start.top + 60,
    ]);
    expect(document.querySelector('[data-chat-tether="tab-1"]')).not.toBeNull();
    // Closed and opened again from its bubble: where the person left it.
    fireEvent.keyDown(openChat()!, { key: "Escape" });
    say("And the dates.");
    act(() => vi.advanceTimersByTime(600));
    fireEvent.click(document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!);
    expect([parseFloat(openChat()!.style.left), parseFloat(openChat()!.style.top)]).toEqual([
      start.left + 120,
      start.top + 60,
    ]);
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("a press on a header button is the button's, never a drag", () => {
    const { send } = setup();
    const chat = openFromBubble(send);
    const where = [chat.style.left, chat.style.top];
    dragBy(within(chat).getByRole("button", { name: "Chat" }), 120, 60);
    expect([openChat()!.style.left, openChat()!.style.top]).toEqual(where);
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("minimises to its strip, tether still running; a press restores it, the ^ closes it", () => {
    const { send } = setup();
    const chat = openFromBubble(send);
    fireEvent.click(within(chat).getByRole("button", { name: "Minimise" }));
    const strip = openChat()!;
    expect(strip.hasAttribute("data-minimized")).toBe(true);
    expect(strip.querySelector("[data-strip-line]")!.textContent).toBe("Here: the venue line.");
    expect(document.querySelector('[data-chat-tether="tab-1"]')).not.toBeNull();
    // Dragged as a strip, it stays a strip.
    dragBy(strip.querySelector<HTMLElement>("[data-drag-handle]")!, 40, 0);
    expect(openChat()!.hasAttribute("data-minimized")).toBe(true);
    // A press without a move restores it.
    dragBy(openChat()!.querySelector<HTMLElement>("[data-drag-handle]")!, 0, 0);
    expect(openChat()!.hasAttribute("data-minimized")).toBe(false);
    fireEvent.click(within(openChat()!).getByRole("button", { name: "Minimise" }));
    fireEvent.click(within(openChat()!).getByRole("button", { name: "Close (Esc)" }));
    expect(openChat()).toBeNull();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("stays where it opened, tethered, while the cursor works on", () => {
    const { send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    say("Here: the venue line.");
    act(() => vi.advanceTimersByTime(600));
    fireEvent.click(document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!);
    const chat = openChat()!;
    const where = [chat.style.left, chat.style.top];
    expect(document.querySelector('[data-chat-tether="tab-1"]')).not.toBeNull();
    // The agent moves on: the cursor goes, the chat stays.
    send(step({ rect: { x: 400, y: 300, w: 40, h: 20 }, target: { ref: "e7" } }));
    expect(cursor()!.style.transform).toBe(at(landing({ x: 400, y: 300, w: 40, h: 20 })));
    expect([openChat()!.style.left, openChat()!.style.top]).toEqual(where);
    // Closing it changes nothing about the agent's work.
    fireEvent.keyDown(openChat()!, { key: "Escape" });
    expect(openChat()).toBeNull();
    expect(document.querySelector('[data-chat-tether="tab-1"]')).toBeNull();
    expect(cursor()).not.toBeNull();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("a quick look that lands on the agent opens its chat docked at its cursor, once", () => {
    const { send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    act(() => vi.advanceTimersByTime(600));
    expect(openChat()).toBeNull();
    act(() => usePresenceLanding.setState({ session: "tab-1", at: Date.now() }));
    const chat = openChat()!;
    expect(chat).not.toBeNull();
    expect(chat.getAttribute("role")).toBe("dialog");
    // Closed by the person, the same landing never opens it again.
    fireEvent.click(within(chat).getByRole("button", { name: "Collapse (Esc)" }));
    send(step({ rect: { x: 300, y: 200, w: 40, h: 20 }, target: { ref: "e9" } }));
    act(() => vi.advanceTimersByTime(600));
    expect(openChat()).toBeNull();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("opens from its face on the tab it works behind, docked under that face", () => {
    const { send } = setup();
    send(step({ tile: "frame-9" }));
    const pill = document.querySelector<HTMLElement>('[data-agent-pill="tab-1"]')!;
    pill.getBoundingClientRect = () =>
      ({
        left: 200,
        top: 10,
        width: 14,
        height: 14,
        right: 214,
        bottom: 24,
        x: 200,
        y: 10,
      }) as DOMRect;
    fireEvent.click(pill);
    const chat = openChat()!;
    expect(chat).not.toBeNull();
    // Just under the face: 6 px below its bottom, aligned to its left.
    expect([chat.style.left, chat.style.top]).toEqual(["200px", "30px"]);
  });

  it("focusing the reply box opens the chat with its composer focused, so the person types straight on", () => {
    const { send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    say("Working on the dates.");
    act(() => vi.advanceTimersByTime(600));
    const box = within(chatBox()!.closest<HTMLElement>("[data-cursor-chat]")!).getByRole(
      "textbox",
    ) as HTMLTextAreaElement;
    act(() => box.focus());
    const reply = within(openChat()!).getByRole("textbox", { name: "Message" });
    expect(document.activeElement).toBe(reply);
    fireEvent.change(reply, { target: { value: "fast reply" } });
    expect((reply as HTMLTextAreaElement).value).toBe("fast reply");
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });

  it("Pause freezes the cursor where it is, grey and tagged paused, until Resume", async () => {
    const { send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    say("Working on the dates.");
    act(() => vi.advanceTimersByTime(600));
    fireEvent.click(document.querySelector<HTMLElement>('[data-cursor-chat="tab-1"]')!);
    const where = cursor()!.style.transform;
    await act(async () => {
      fireEvent.click(within(openChat()!).getByRole("button", { name: /^Pause driving/ }));
    });
    expect(pauses.pause).toHaveBeenCalledWith("tab-1", "Mira");
    // The engine answers with its paused event.
    send({
      kind: "view-action",
      phase: "paused",
      by: { agent: "Mira", session: "tab-1" },
    } as never);
    expect(cursor()!.hasAttribute("data-agent-paused")).toBe(true);
    expect(cursor()!.textContent).toContain("paused");
    // A late step (already in flight) never moves it.
    send(step({ rect: { x: 400, y: 300, w: 40, h: 20 }, target: { ref: "e7" } }));
    expect(cursor()!.style.transform).toBe(where);
    // It can still chat while paused.
    expect(within(openChat()!).getByRole("textbox", { name: "Message" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(openChat()!).getByRole("button", { name: /^Resume driving/ }));
    });
    expect(pauses.resume).toHaveBeenCalledWith("tab-1", "Mira");
    send({
      kind: "view-action",
      phase: "resumed",
      by: { agent: "Mira", session: "tab-1" },
    } as never);
    expect(cursor()!.hasAttribute("data-agent-paused")).toBe(false);
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
  });
});
