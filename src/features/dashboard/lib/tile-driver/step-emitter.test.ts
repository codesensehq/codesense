// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(() => Promise.resolve()) }));

import { frameStep, placeFrameStep, placeHostRect, stepEmitter } from "./step-emitter";

const BASE = {
  kind: "view-action",
  generic: true,
  phase: "step",
  tile: "frame-1",
  app: "gmail",
  target: { file: "tiles/inbox.html", ref: "e4" },
  what: "type",
  why: "draft the reply",
  by: { agent: "Helper", session: "tab-1" },
  chars: 12,
  at: 1,
};

function emitter() {
  const sent: Record<string, unknown>[] = [];
  const frames: (() => void)[] = [];
  const timers: { at: number; f: () => void }[] = [];
  let clock = 0;
  const emit = stepEmitter(
    BASE,
    (e) => sent.push(e),
    (f) => frames.push(f),
    (f, ms) => timers.push({ at: clock + ms, f }),
    () => clock,
  )!;
  const tick = () => frames.splice(0).forEach((f) => f());
  /** Moves the clock on by `ms`, one 16 ms frame at a time, running frames and due timers. */
  const pass = (ms: number) => {
    for (let t = 0; t < ms; t += 16) {
      clock += 16;
      tick();
      for (const due of timers.filter((d) => d.at <= clock)) {
        timers.splice(timers.indexOf(due), 1);
        due.f();
      }
    }
  };
  return { emit, sent, tick, pass };
}

describe("stepEmitter", () => {
  it("builds each step on the op's own event: its agent, why and tile, with where and how far", () => {
    const { emit, sent, tick } = emitter();
    emit({
      step: "acting",
      target: { ref: "e4", role: "textbox", name: "Message" },
      rect: { x: 10, y: 20, w: 300, h: 40 },
      progress: { typed: 3, total: 12 },
    });
    tick();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "view-action",
      generic: true,
      phase: "step",
      op: "type",
      step: "acting",
      tile: "frame-1",
      app: "gmail",
      why: "draft the reply",
      by: { agent: "Helper", session: "tab-1" },
      target: { file: "tiles/inbox.html", ref: "e4", role: "textbox", name: "Message" },
      rect: { x: 10, y: 20, w: 300, h: 40 },
      progress: { typed: 3, total: 12 },
    });
  });

  it("sends one step per animation frame, the newest, and yielded or done at once", () => {
    const { emit, sent, tick } = emitter();
    emit({ step: "moving" });
    emit({ step: "acting", progress: { typed: 1, total: 12 } });
    emit({ step: "acting", progress: { typed: 2, total: 12 } });
    expect(sent).toHaveLength(0);
    tick();
    expect(sent.map((e) => e.progress)).toEqual([{ typed: 2, total: 12 }]);
    emit({ step: "acting", progress: { typed: 3, total: 12 } });
    emit({ step: "done", progress: { typed: 12, total: 12 } });
    expect(sent.map((e) => e.step)).toEqual(["acting", "done"]);
    tick();
    expect(sent).toHaveLength(2);
  });

  it("sends a follow at most every 100 ms during a smooth scroll, the newest, and never ends short", () => {
    const { emit, sent, pass } = emitter();
    const follow = (y: number) =>
      emit({ step: "acting", follow: true, rect: { x: 0, y, w: 10, h: 10 } } as never);
    // One frame of a 60 Hz scroll for a second: 60 follows measured.
    for (let y = 0; y < 60; y++) {
      follow(y);
      pass(16);
    }
    pass(200);
    const follows = sent.filter((e) => e.follow);
    expect(follows.length).toBeLessThanOrEqual(11);
    expect(follows.length).toBeGreaterThanOrEqual(8);
    // The last place the element was measured is the last one sent.
    expect((follows.at(-1)!.rect as { y: number }).y).toBe(59);
  });

  it("a new target goes on the next frame, even while a follow waits", () => {
    const { emit, sent, pass, tick } = emitter();
    emit({ step: "acting", follow: true, rect: { x: 0, y: 1, w: 10, h: 10 } } as never);
    tick();
    emit({ step: "acting", follow: true, rect: { x: 0, y: 2, w: 10, h: 10 } } as never);
    emit({ step: "moving", rect: { x: 50, y: 50, w: 10, h: 10 } } as never);
    tick();
    expect(sent.map((e) => e.step)).toEqual(["acting", "moving"]);
    pass(200);
    expect(sent).toHaveLength(2);
  });

  it("reports nothing for an op the engine sent without its event", () => {
    expect(stepEmitter(undefined)).toBeNull();
    expect(stepEmitter("x")).toBeNull();
  });
});

describe("a frame's step, as the host takes it", () => {
  it("passes a known step with short strings and finite numbers, and nothing else", () => {
    expect(frameStep({ step: "teleport" })).toBeNull();
    expect(frameStep({ step: 3 })).toBeNull();
    const step = frameStep({
      step: "acting",
      target: { ref: "e1", role: "button", name: "x".repeat(500) },
      rect: { x: 1, y: Infinity, w: 3, h: 4 },
      progress: { typed: "2", total: 9 },
    })!;
    expect(step.step).toBe("acting");
    expect(step.target!.name).toHaveLength(100);
    expect(step.rect).toBeUndefined();
    expect(step.progress).toBeUndefined();
  });

  it("moves its rect from the frame's viewport into the tile's box", () => {
    document.body.innerHTML = `<div data-tile-frame="t"><iframe></iframe></div>`;
    const tile = document.querySelector("[data-tile-frame]")!;
    const frame = document.querySelector("iframe")!;
    const box = (left: number, top: number) => () =>
      ({ left, top, width: 100, height: 100 }) as DOMRect;
    tile.getBoundingClientRect = box(200, 100);
    frame.getBoundingClientRect = box(210, 140);
    const placed = placeFrameStep({ step: "acting", rect: { x: 5, y: 6, w: 50, h: 20 } }, frame);
    expect(placed.rect).toEqual({ x: 15, y: 46, w: 50, h: 20 });
    // A host tile's element: its box relative to its tile.
    const button = document.createElement("button");
    tile.append(button);
    button.getBoundingClientRect = () =>
      ({ left: 230, top: 130, width: 40, height: 18 }) as DOMRect;
    expect(placeHostRect(button, tile)).toEqual({ x: 30, y: 30, w: 40, h: 18 });
    document.body.innerHTML = "";
  });

  it("counts the frame's border and the scale it is drawn at (a zoomed tile)", () => {
    document.body.innerHTML = `<div data-tile-frame="t"><iframe></iframe></div>`;
    const tile = document.querySelector("[data-tile-frame]")!;
    const frame = document.querySelector("iframe")!;
    tile.getBoundingClientRect = () =>
      ({ left: 200, top: 100, width: 400, height: 400 }) as DOMRect;
    // Laid out 200 wide with a 2 px border, drawn at 1.25: 250 wide on screen.
    frame.getBoundingClientRect = () =>
      ({ left: 210, top: 140, width: 250, height: 250 }) as DOMRect;
    Object.defineProperty(frame, "offsetWidth", { value: 200 });
    Object.defineProperty(frame, "offsetHeight", { value: 200 });
    Object.defineProperty(frame, "clientLeft", { value: 2 });
    Object.defineProperty(frame, "clientTop", { value: 2 });
    const placed = placeFrameStep({ step: "acting", rect: { x: 8, y: 16, w: 16, h: 16 } }, frame);
    expect(placed.rect).toEqual({ x: 10 + 2.5 + 10, y: 40 + 2.5 + 20, w: 20, h: 20 });
    document.body.innerHTML = "";
  });

  it("passes a follow (the same step measured again) only with its rect", () => {
    expect(frameStep({ step: "acting", follow: true, rect: { x: 1, y: 2, w: 3, h: 4 } })).toEqual({
      step: "acting",
      follow: true,
      rect: { x: 1, y: 2, w: 3, h: 4 },
    });
    expect(frameStep({ step: "acting", follow: true })).toEqual({ step: "acting" });
  });
});
