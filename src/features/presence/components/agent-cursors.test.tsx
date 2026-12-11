// SPDX-License-Identifier: MIT
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import type { AgentSessionRow } from "@/features/viewer/lib/cli-workspace/transport/terminal-launch-source";
import { resetPresenceControlsForTests, setHidden } from "../lib/presence-control";
import type { ActionEvent } from "../lib/presence-model";
import { usePresenceStore } from "../lib/presence-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { AgentCursors } from "./agent-cursors";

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

const cursorIn = (frame: HTMLElement) =>
  frame.querySelector<HTMLElement>('[data-agent-cursor="tab-1"]');

beforeEach(() => {
  chats.messages = [];
  vi.useFakeTimers({ now: Date.parse("2026-12-10T09:05:07"), toFake: ["Date", "setInterval"] });
  usePresenceStore.setState({ bySession: {} });
  resetPresenceControlsForTests();
});
afterEach(() => {
  vi.useRealTimers();
  useAgentListProjectionStore.setState({ sessions: null });
  document.body.innerHTML = "";
});

describe("agents at work in the tiles", () => {
  it("draws nothing until an agent acts", () => {
    const { frame } = setup();
    expect(cursorIn(frame)).toBeNull();
  });

  it("a driving agent's pointer goes to its target, with its face and name", () => {
    const { frame, send } = setup();
    send(step());
    const cursor = cursorIn(frame)!;
    expect(cursor.style.transform).toBe("translate(112px, 60px)");
    expect(cursor.textContent).toBe("Mira");
    expect(cursor.querySelector("svg")).not.toBeNull();
    // A pointer only: no caption, why or edge marker.
    expect(cursor.textContent).not.toContain("Opening");
    expect(frame.querySelector(".cs-agent-layer")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("moves with each step, and stays parked where it was, quieter, once the agent stops", () => {
    const { frame, send } = setup();
    send(step());
    send(step({ rect: { x: 300, y: 200, w: 40, h: 20 } }));
    expect(cursorIn(frame)!.style.transform).toBe("translate(312px, 210px)");
    expect(cursorIn(frame)!.hasAttribute("data-agent-parked")).toBe(false);
    act(() => vi.advanceTimersByTime(2_100));
    // Online, it never goes: parked at its last target, dimmed.
    expect(cursorIn(frame)!.style.transform).toBe("translate(312px, 210px)");
    expect(cursorIn(frame)!.hasAttribute("data-agent-parked")).toBe(true);
    // Driving again wakes it.
    send(step());
    expect(cursorIn(frame)!.hasAttribute("data-agent-parked")).toBe(false);
  });

  it("stays while the agent waits for the person or idles, however long", () => {
    const { frame, send } = setup([
      { ...MIRA, effectiveStatus: "awaiting-answer" } as unknown as AgentSessionRow,
    ]);
    send(step());
    act(() => vi.advanceTimersByTime(10 * 60_000));
    expect(cursorIn(frame)!.hasAttribute("data-agent-parked")).toBe(true);
  });

  it("goes when the agent's session ends, and comes back with it", () => {
    const { frame, send } = setup();
    send(step());
    act(() => vi.advanceTimersByTime(5_000));
    expect(cursorIn(frame)).not.toBeNull();
    act(() =>
      useAgentListProjectionStore.setState({
        sessions: [{ ...MIRA, alive: false } as unknown as AgentSessionRow],
      }),
    );
    expect(cursorIn(frame)).toBeNull();
    act(() => useAgentListProjectionStore.setState({ sessions: [MIRA] }));
    expect(cursorIn(frame)).not.toBeNull();
    act(() => useAgentListProjectionStore.setState({ sessions: [] }));
    expect(cursorIn(frame)).toBeNull();
  });

  it("glides to each new target, 250 to 400 ms by distance, and never jumps", () => {
    const { frame, send } = setup();
    send(step());
    // Where it first appears, it is just there.
    expect(cursorIn(frame)!.dataset.agentMoveMs).toBe("0");
    send(step({ rect: { x: 130, y: 50, w: 120, h: 24 } }));
    expect(cursorIn(frame)!.dataset.agentMoveMs).toBe("258");
    send(step({ rect: { x: 900, y: 600, w: 40, h: 20 } }));
    expect(cursorIn(frame)!.dataset.agentMoveMs).toBe("400");
    expect(cursorIn(frame)!.style.transitionDuration).toBe("400ms");
    // A step on the same target changes nothing.
    send(step({ rect: { x: 900, y: 600, w: 40, h: 20 } }));
    expect(cursorIn(frame)!.dataset.agentMoveMs).toBe("400");
  });

  it("jumps when the person set Agent cursor: Jump, or under reduced motion", () => {
    const { frame, send } = setup();
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
    send(step());
    send(step({ rect: { x: 600, y: 300, w: 40, h: 20 } }));
    expect(cursorIn(frame)!.dataset.agentMoveMs).toBe("0");
    act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
    const media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as unknown as MediaQueryList);
    send(step({ rect: { x: 100, y: 50, w: 120, h: 24 } }));
    expect(cursorIn(frame)!.dataset.agentMoveMs).toBe("0");
    media.mockRestore();
  });

  it("an agent in a background tab shows its face on that tab's pill, not over the tile", () => {
    const { frame, send } = setup();
    send(step({ tile: "frame-9" }));
    expect(document.querySelector('[data-tile-tab="app:b"] [data-agent-pill="tab-1"]')).not.toBe(
      null,
    );
    expect(document.querySelectorAll('[data-agent-pill="tab-1"]')).toHaveLength(1);
    expect(cursorIn(frame)).toBeNull();
  });

  it("a hidden agent draws nothing over tiles", () => {
    const { frame, send } = setup();
    send(step());
    expect(cursorIn(frame)).not.toBeNull();
    act(() => setHidden({ role: "team/mira" }, true));
    expect(cursorIn(frame)).toBeNull();
    send(step({ tile: "frame-9" }));
    expect(document.querySelector('[data-agent-pill="tab-1"]')).toBeNull();
  });

  it("an agent with no session row yet draws nothing", () => {
    const { frame, send } = setup([]);
    send(step());
    expect(cursorIn(frame)).toBeNull();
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
    const say = (text: string, at = Date.now()) =>
      act(() => {
        chats.messages = [
          ...chats.messages,
          { from: "team/mira", to: "human", text, summary: null, createdAtMs: at },
        ];
        // The thread re-reads on its change events; the clock's tick redraws.
        vi.advanceTimersByTime(0);
      });
    const bubbleIn = (frame: HTMLElement) =>
      frame.querySelector<HTMLElement>('[data-agent-bubble="tab-1"]');

    it("shows the agent's latest message once the pointer settles, never while it moves", () => {
      const { frame, send } = setup();
      send(step());
      send(step({ rect: { x: 400, y: 200, w: 40, h: 20 } }));
      say("This paragraph sets the offsite dates.");
      send(step({ rect: { x: 400, y: 200, w: 40, h: 20 } }));
      // Still gliding (its move takes 335 ms): no bubble.
      expect(bubbleIn(frame)).toBeNull();
      act(() => vi.advanceTimersByTime(600));
      expect(bubbleIn(frame)?.textContent).toBe("This paragraph sets the offsite dates.");
      // It moves: the bubble goes at once.
      send(step({ rect: { x: 100, y: 50, w: 120, h: 24 } }));
      expect(bubbleIn(frame)).toBeNull();
    });

    it("keeps the pointer awake a while for its message, then the bubble goes and it parks", () => {
      const { frame, send } = setup();
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
      send(step());
      act(() => vi.advanceTimersByTime(1_500));
      say("Here: the venue line.");
      act(() => vi.advanceTimersByTime(1_000));
      // Past the 2 s a pointer stays without a message, it is still there, talking.
      expect(cursorIn(frame)).not.toBeNull();
      expect(bubbleIn(frame)?.textContent).toBe("Here: the venue line.");
      expect(cursorIn(frame)!.hasAttribute("data-agent-parked")).toBe(false);
      act(() => vi.advanceTimersByTime(8_000));
      expect(bubbleIn(frame)).toBeNull();
      expect(cursorIn(frame)!.hasAttribute("data-agent-parked")).toBe(true);
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
    });

    it("stays inside a narrow tile: no wider than the tile allows, never past its right edge", () => {
      const { frame, send } = setup();
      Object.defineProperty(frame, "clientWidth", { configurable: true, value: 200 });
      Object.defineProperty(frame, "clientHeight", { configurable: true, value: 400 });
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "jump" }));
      send(step({ rect: { x: 150, y: 50, w: 40, h: 20 } }));
      say("A long note about the venue, the dates and who is coming along.");
      act(() => vi.advanceTimersByTime(600));
      const bubble = bubbleIn(frame)!;
      const left = parseFloat(bubble.style.left);
      const maxWidth = parseFloat(bubble.style.maxWidth);
      expect(left).toBeGreaterThanOrEqual(4);
      expect(left + maxWidth).toBeLessThanOrEqual(196);
      act(() => useViewerStore.getState().updateSettings({ agentCursor: "glide" }));
    });

    it("a message from before its last step, or to someone else, never shows", () => {
      const { frame, send } = setup();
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
      expect(bubbleIn(frame)).toBeNull();
    });
  });
});
