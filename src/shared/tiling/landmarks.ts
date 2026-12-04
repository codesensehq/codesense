// SPDX-License-Identifier: MIT
/**
 * The window's F6 stops, in order. A region registers its element while it shows; F6 moves focus
 * to the next registered stop after the one holding focus, ⇧F6 to the one before, wrapping at the
 * ends, and a stop no region has registered is skipped. Entering a stop focuses where focus last
 * was inside it, or else the region itself. The region draws its own role and name.
 *
 * Stops can nest (the CLI workspace holds the tiles while it hosts them): the stop holding focus
 * is the innermost one, and a stop remembers only focus that no stop inside it holds.
 *
 * A stop can have parts drawn outside its element (the tile bodies, drawn in one layer over the
 * main row): focus in a part counts as focus in the stop.
 *
 * A stop can be only some elements inside its own (`only`, a selector: the tiles' dividers): focus
 * elsewhere in it is the enclosing stop's, entering it with no last focus focuses the first shown
 * one, and with none shown it is skipped.
 *
 * A window place that draws a second tile host takes its own stop (`area:‹name›`): F6 visits those
 * after the dividers, or after the tiles in an order without dividers, in the order they
 * registered. An order that names the area stops' place (`AREA_STOPS`) puts them there instead.
 *
 * Three orders: the classic window's (`LANDMARK_ORDER`), the bottom slot's
 * (`BOTTOM_SLOT_LANDMARK_ORDER`), and main as the slot's (`MAIN_SLOT_LANDMARK_ORDER`): main's
 * strip, header, tiles and dividers, then the right edge, then each area's stop (the bottom), then
 * the Agents dock beside the bottom.
 */
import { useEffect, useState } from "react";

/** Every F6 stop, in the order F6 visits them. */
export const LANDMARK_ORDER = [
  "title-bar",
  "nav",
  "workspace-header",
  "tiles",
  "dividers",
  "pinned-edge",
  "strip",
  "cli",
  "dock",
] as const;

/** A second tile host's own stop, beside the window's one `tiles` stop. */
export type AreaStop = `area:${string}`;

export type LandmarkStop = (typeof LANDMARK_ORDER)[number] | AreaStop;

/** The main window's stops with its bottom a workspace slot: the slot's strip is its top row, so
 *  it comes before the slot's header and tiles, and the Agents dock beside the tiles after them.
 *  Only the slot's dock registers the `dock` stop, so the classic order never meets it. The slot
 *  has no dividers stop (its dividers take Tab and the arrows) and no `cli` stop: the CLI's group
 *  is the slot's own box, which the tiles stop already enters, so F6 never lands on it twice. */
export const BOTTOM_SLOT_LANDMARK_ORDER: readonly LandmarkStop[] = [
  "title-bar",
  "nav",
  "strip",
  "workspace-header",
  "tiles",
  "dock",
  "pinned-edge",
];

/** Where an order places the second tile hosts' stops; without it they follow the dividers, or the
 *  tiles in an order with no dividers. */
const AREA_STOPS: AreaStop = "area:*";

/** The main window's stops with main a workspace slot beside the bottom: main's strip, header,
 *  tiles and their dividers, then the right edge, then the area stops (the bottom's) and the
 *  Agents dock beside the bottom. The bottom is an area stop of its own, never a second `tiles`,
 *  and its dividers are inside its stop. */
export const MAIN_SLOT_LANDMARK_ORDER: readonly LandmarkStop[] = [
  "title-bar",
  "nav",
  "strip",
  "workspace-header",
  "tiles",
  "dividers",
  "pinned-edge",
  AREA_STOPS,
  "dock",
];

const regions = new Map<LandmarkStop, HTMLElement>();
const lastFocus = new WeakMap<HTMLElement, Element>();
const parts = new Map<HTMLElement, LandmarkStop>();
const onlyOf = new WeakMap<HTMLElement, string>();

/** Registers `el` as `stop` until the returned unregister is called; with `only`, the stop is
 *  just the elements inside `el` that match it. */
export function registerLandmark(
  stop: LandmarkStop,
  el: HTMLElement,
  { only }: { only?: string } = {},
): () => void {
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target instanceof Element && innermostOf(target) === el) lastFocus.set(el, target);
  };
  regions.set(stop, el);
  if (only) onlyOf.set(el, only);
  el.addEventListener("focusin", onFocusIn);
  return () => {
    el.removeEventListener("focusin", onFocusIn);
    onlyOf.delete(el);
    if (regions.get(stop) === el) regions.delete(stop);
  };
}

/** Registers `part` as drawn by `stop` until the returned unregister is called. */
export function registerLandmarkPart(stop: LandmarkStop, part: HTMLElement): () => void {
  const onFocusIn = (event: FocusEvent) => {
    const region = regions.get(stop);
    const target = event.target;
    if (region && target instanceof Element && innermostOf(target) === region) {
      lastFocus.set(region, target);
    }
  };
  parts.set(part, stop);
  part.addEventListener("focusin", onFocusIn);
  return () => {
    part.removeEventListener("focusin", onFocusIn);
    if (parts.get(part) === stop) parts.delete(part);
  };
}

/** A ref that registers its element as `stop` while `present`. */
export function useLandmark(stop: LandmarkStop, present = true): (el: HTMLElement | null) => void {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => (present && el ? registerLandmark(stop, el) : undefined), [stop, el, present]);
  return setEl;
}

/** Moves focus to the next stop (`1`) or the previous one (`-1`) in `order` from the one holding
 *  focus; from outside every stop, to the first or the last. False with no stop to go to. */
export function focusLandmark(
  step: 1 | -1,
  order: readonly LandmarkStop[] = LANDMARK_ORDER,
): boolean {
  const areas = [...regions.keys()].filter((stop) => stop.startsWith("area:"));
  const stops = order.includes(AREA_STOPS)
    ? order.flatMap((stop) => (stop === AREA_STOPS ? areas : [stop]))
    : order.flatMap((stop) =>
        stop === (order.includes("dividers") ? "dividers" : "tiles") ? [stop, ...areas] : [stop],
      );
  const shown = stops.flatMap((stop) => {
    const el = regions.get(stop);
    return el && isShown(el) ? [el] : [];
  });
  if (shown.length === 0) return false;
  const active = document.activeElement;
  const at = active ? shown.indexOf(innermostOf(active) as HTMLElement) : -1;
  const from = at < 0 ? (step > 0 ? -1 : shown.length) : at;
  // A stop that takes no focus (one under `display: none`) is skipped too.
  for (let i = 1; i <= shown.length; i++) {
    if (enter(shown[(from + step * i + shown.length * 2) % shown.length])) return true;
  }
  return false;
}

/** Moves focus into `stop`, as F6 entering it would. False when no shown region is that stop or
 *  it took no focus. */
export function focusLandmarkStop(stop: LandmarkStop): boolean {
  const el = regions.get(stop);
  return !!el && isShown(el) && enter(el);
}

/** The innermost shown stop holding `el`, or null; in a part, the stop that draws it. */
function innermostOf(el: Element): HTMLElement | null {
  const inner = innermostRegionOf(el);
  if (inner) return inner;
  for (const [part, stop] of parts) {
    const region = regions.get(stop);
    if (part.contains(el) && region && isShown(region)) return region;
  }
  return null;
}

function innermostRegionOf(el: Element): HTMLElement | null {
  let inner: HTMLElement | null = null;
  for (const region of regions.values()) {
    if (holds(region, el) && isShown(region) && (!inner || inner.contains(region))) {
      inner = region;
    }
  }
  return inner;
}

/** Whether `region` holds `el`: inside it, and one of its `only` elements when it has them. */
function holds(region: HTMLElement, el: Element): boolean {
  const only = onlyOf.get(region);
  if (!only) return region.contains(el);
  const match = el.closest(only);
  return !!match && region.contains(match);
}

function isShown(el: HTMLElement): boolean {
  return (
    el.isConnected &&
    !el.closest("[inert], [hidden]") &&
    (typeof el.checkVisibility !== "function" || el.checkVisibility())
  );
}

/** Focuses where focus last was in `region`, else `region` itself (the first shown of its `only`
 *  elements when it has them); false if none took it. A last focus that a stop registered since
 *  inside `region` holds is that stop's, not this. */
function enter(region: HTMLElement): boolean {
  const last = lastFocus.get(region);
  if (last instanceof HTMLElement && innermostOf(last) === region && !last.closest("[inert]")) {
    last.focus();
    if (document.activeElement === last) return true;
  }
  const only = onlyOf.get(region);
  if (only) {
    const first = [...region.querySelectorAll<HTMLElement>(only)].find(isShown);
    first?.focus();
    return !!first && document.activeElement === first;
  }
  if (!region.hasAttribute("tabindex")) region.tabIndex = -1;
  region.focus();
  return document.activeElement === region;
}
