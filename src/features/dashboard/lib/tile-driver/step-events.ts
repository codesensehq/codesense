// SPDX-License-Identifier: MIT
/**
 * The driver's steps as action events, for presence (the ring, the cursor, follow mode): where
 * the agent is in a tile and what it is doing there, between an op's `started` and `finished`
 * events. Each is an `app:action-event` with `phase: "step"`, built on the op's own event from
 * the engine (its tile, app, `by` and `why`), plus:
 *
 * - `step`: `moving` (outlining the target), `acting`, `yielded` (the person took the field) or
 *   `done`;
 * - `target {ref, role, name}` and `rect {x, y, w, h}`, the target's box relative to the tile;
 * - `progress {typed, total}` while typing; never the text itself.
 *
 * This module is what the frame and host drivers share to describe a step; `step-emitter.ts`, in
 * the host alone, turns steps into events.
 */
import { computeAccessibleName } from "dom-accessibility-api";

import { cap, roleOf } from "./snapshot";

type StepName = "moving" | "acting" | "yielded" | "done";
export type Rect = { x: number; y: number; w: number; h: number };
type Progress = { typed: number; total: number };

/** One step as a driver reports it: what it is doing, on which element, how far into typing. */
export type StepReport = (step: StepName, element: Element | null, progress?: Progress) => void;

/** A step as it crosses from a frame to the host: the element already described and measured in
 *  the frame's own viewport. */
export type DriveStep = {
  step: StepName;
  target?: { ref: string; role: string; name: string };
  rect?: Rect;
  progress?: Progress;
  /** The same step measured again because its element moved: only `rect` is news. */
  follow?: true;
};

/** `element` described for a step: its ref (when it has one), role and accessible name. */
export function describeTarget(element: Element, ref: string): DriveStep["target"] {
  let name = "";
  try {
    name = computeAccessibleName(element);
  } catch {
    name = "";
  }
  return { ref, role: roleOf(element) || "generic", name: cap(name, 100) };
}

/** `element`'s box in its own viewport, to a hundredth of a pixel (the cursor aims at its exact
 *  centre). */
export function viewportRect(element: Element): Rect {
  const r = element.getBoundingClientRect();
  const hundredth = (v: number) => Math.round(v * 100) / 100;
  return {
    x: hundredth(r.left),
    y: hundredth(r.top),
    w: hundredth(r.width),
    h: hundredth(r.height),
  };
}
