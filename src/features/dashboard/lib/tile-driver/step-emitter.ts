// SPDX-License-Identifier: MIT
/**
 * The host's side of the driver's steps (`step-events.ts`): each becomes an `app:action-event`
 * with `phase: "step"` over the op's own event from the engine. Steps are position, not a log:
 * one per animation frame per op, the newest winning, while `yielded` and `done` go out at once.
 * A follow (the same target measured again as the page scrolls or reflows) goes out at most every
 * `FOLLOW_EVERY_MS`, the newest winning: a smooth scroll is not 60 presence updates a second.
 */
import { emit } from "@tauri-apps/api/event";

import type { DriveStep, Rect } from "./step-events";

/** `rect` moved from a viewport whose origin sits at `origin` to one at `tile` (both measured in
 *  the same outer viewport), scaled by `scale` (a frame drawn zoomed or shrunk): a frame's box
 *  made relative to its tile. Not rounded: the cursor aims at its exact centre. */
function relativeTo(
  rect: Rect,
  origin: { x: number; y: number },
  tile: { x: number; y: number },
  scale = { x: 1, y: 1 },
): Rect {
  return {
    x: rect.x * scale.x + origin.x - tile.x,
    y: rect.y * scale.y + origin.y - tile.y,
    w: rect.w * scale.x,
    h: rect.h * scale.y,
  };
}

/** The least time between two follows of one op. */
export const FOLLOW_EVERY_MS = 100;

const sendActionEvent = (event: Record<string, unknown>) =>
  void emit("app:action-event", event).catch(() => {});

/**
 * The emitter of one op's steps over `base`, the op's event from the engine. Null with no base:
 * an op the engine sent without one (an older engine, a test) reports nothing.
 */
export function stepEmitter(
  base: unknown,
  send: (event: Record<string, unknown>) => void = sendActionEvent,
  schedule: (flush: () => void) => void = (flush) => requestAnimationFrame(flush),
  later: (flush: () => void, ms: number) => void = (flush, ms) => void setTimeout(flush, ms),
  now: () => number = () => performance.now(),
): ((step: DriveStep) => void) | null {
  if (!base || typeof base !== "object") return null;
  const op = base as Record<string, unknown>;
  let pending: DriveStep | null = null;
  /** A flush is asked for: on the next frame, or later for a follow. */
  let nextFrame = false;
  let delayed = false;
  let lastFollowAt = Number.NEGATIVE_INFINITY;
  const flush = () => {
    if (!pending) return;
    const step = pending;
    pending = null;
    const target =
      step.target && typeof op.target === "object" && op.target
        ? { ...(op.target as Record<string, unknown>), ...step.target }
        : op.target;
    send({
      ...op,
      phase: "step",
      op: op.what,
      step: step.step,
      target,
      ...(step.rect ? { rect: step.rect } : {}),
      ...(step.progress ? { progress: step.progress } : {}),
      ...(step.follow ? { follow: true } : {}),
      at: Date.now(),
    });
    if (step.follow) lastFollowAt = now();
  };
  const onNextFrame = () => {
    if (nextFrame) return;
    nextFrame = true;
    schedule(() => {
      nextFrame = false;
      flush();
    });
  };
  return (step) => {
    pending = step;
    if (step.step === "yielded" || step.step === "done") {
      flush();
      return;
    }
    // A new target goes on the next frame, even with a follow waiting.
    if (!step.follow) return onNextFrame();
    if (nextFrame || delayed) return;
    const wait = lastFollowAt + FOLLOW_EVERY_MS - now();
    if (wait <= 0) return onNextFrame();
    delayed = true;
    later(() => {
      delayed = false;
      flush();
    }, wait);
  };
}

const STEPS: readonly string[] = ["moving", "acting", "yielded", "done"];
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** A frame's step message, checked: the page is untrusted, so only a known step, short strings and
 *  finite numbers pass. Null for anything else. */
export function frameStep(data: Record<string, unknown>): DriveStep | null {
  if (typeof data.step !== "string" || !STEPS.includes(data.step)) return null;
  const step: DriveStep = { step: data.step as DriveStep["step"] };
  const t = data.target as Record<string, unknown> | undefined;
  if (t && typeof t === "object")
    step.target = { ref: text(t.ref, 32), role: text(t.role, 40), name: text(t.name, 100) };
  const r = data.rect as Record<string, unknown> | undefined;
  if (r && typeof r === "object" && num(r.x) && num(r.y) && num(r.w) && num(r.h))
    step.rect = { x: r.x, y: r.y, w: r.w, h: r.h };
  const p = data.progress as Record<string, unknown> | undefined;
  if (p && typeof p === "object" && num(p.typed) && num(p.total))
    step.progress = { typed: p.typed, total: p.total };
  if (data.follow === true && step.rect) step.follow = true;
  return step;
}

/** The tile an element is drawn in: its tile frame, else `fallback`. */
function tileOf(el: Element, fallback: Element): Element {
  return el.closest("[data-tile-frame]") ?? fallback;
}

/**
 * A frame's step with its rect moved from the frame's viewport into its tile's box. The frame's
 * viewport starts inside its border, and is drawn at the scale its box has to its own width (a
 * zoomed or transformed tile, the app's zoom): both count, so the rect lands on the element as the
 * person sees it.
 */
export function placeFrameStep(step: DriveStep, frame: HTMLIFrameElement | null): DriveStep {
  if (!step.rect || !frame) return step;
  const at = frame.getBoundingClientRect();
  const tile = tileOf(frame, frame).getBoundingClientRect();
  const scale = {
    x: frame.offsetWidth > 0 ? at.width / frame.offsetWidth : 1,
    y: frame.offsetHeight > 0 ? at.height / frame.offsetHeight : 1,
  };
  const origin = {
    x: at.left + frame.clientLeft * scale.x,
    y: at.top + frame.clientTop * scale.y,
  };
  return {
    ...step,
    rect: relativeTo(step.rect, origin, { x: tile.left, y: tile.top }, scale),
  };
}

/** A host tile's step: `element`'s box relative to the tile that holds `root`. */
export function placeHostRect(element: Element, root: Element): Rect {
  const r = element.getBoundingClientRect();
  const tile = tileOf(root, root).getBoundingClientRect();
  return relativeTo(
    { x: r.left, y: r.top, w: r.width, h: r.height },
    { x: 0, y: 0 },
    { x: tile.left, y: tile.top },
  );
}
