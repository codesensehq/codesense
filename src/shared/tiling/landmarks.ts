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
 * main row; the file area's tabs, in the title bar's cell): focus in a part counts as focus in the
 * stop, even where the part sits inside another stop's element.
 *
 * A stop can be only some elements inside its own (`only`, a selector: the tiles' dividers): focus
 * elsewhere in it is the enclosing stop's, entering it with no last focus focuses the first shown
 * one, and with none shown it is skipped.
 *
 * A stop can have an entry (`entry`, a selector, matched in its element and its parts: the bottom
 * slot's label in its strip, the file area's shown tab in the top row): entering the stop focuses
 * its first shown entry before anywhere focus last was in it. An entry drawn
 * outside the stop's element (a slot's label above its tiles) registers itself
 * (`registerLandmarkEntry`): it is a part of the stop, entered first, and keeps the stop in the
 * walk while the stop's own element is hidden (the slot at rest, only its label drawn).
 *
 * A window place that draws a second tile host takes its own stop (`area:‹name›`): F6 visits those
 * after the dividers, or after the tiles in an order without dividers, in the order they
 * registered. An order that names the area stops' place (`AREA_STOPS`) puts them there instead.
 *
 * Three orders: the classic window's (`LANDMARK_ORDER`), the bottom slot's
 * (`BOTTOM_SLOT_LANDMARK_ORDER`), and main as the slot's (`MAIN_SLOT_LANDMARK_ORDER`): main's
 * strip, header, tiles and dividers, then the right edge, then each area's stop (the bottom), then
 * the Agents dock beside the bottom. With the right slot, its stop takes the right edge's place
 * (`RIGHT_SLOT_LANDMARK_ORDER`, `MAIN_RIGHT_SLOT_LANDMARK_ORDER`), so F6 visits main, then right,
 * then the bottom.
 */
import { useEffect, useState } from "react";

/** Every F6 stop, in the order F6 visits them. */
export const LANDMARK_ORDER = [
  "title-bar",
  "nav",
  "workspace-header",
  "tiles",
  "dividers",
  "file-area",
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
 *  tiles and their dividers, then the file area (its stop is skipped while it is hidden or
 *  closed), then the right edge, then the area stops (the bottom's) and the
 *  Agents dock beside the bottom. The bottom is an area stop of its own, never a second `tiles`,
 *  and its dividers are inside its stop. */
export const MAIN_SLOT_LANDMARK_ORDER: readonly LandmarkStop[] = [
  "title-bar",
  "nav",
  "strip",
  "workspace-header",
  "tiles",
  "dividers",
  "file-area",
  "pinned-edge",
  AREA_STOPS,
  "dock",
];

/** `order` with the file area's stop right after the nav's, where the area is drawn when it is on
 *  main's left: F6 follows the visual order. */
export function withFileAreaOnLeft(order: readonly LandmarkStop[]): readonly LandmarkStop[] {
  const rest = order.filter((stop) => stop !== "file-area");
  const at = rest.indexOf("nav");
  return at < 0 ? order : [...rest.slice(0, at + 1), "file-area", ...rest.slice(at + 1)];
}

/** The right slot's stop: the place the right edge had in each order. */
export const RIGHT_SLOT_STOP: AreaStop = "area:right";

/** The main window's stops with the right slot and the bottom slot, main the team view: main's
 *  stops, then right (its label first), then the bottom's strip, header, tiles and dock. The right
 *  slot has the main window's right edge, so there is no `pinned-edge` stop. */
export const RIGHT_SLOT_LANDMARK_ORDER: readonly LandmarkStop[] = [
  "title-bar",
  "nav",
  RIGHT_SLOT_STOP,
  "strip",
  "workspace-header",
  "tiles",
  "dock",
];

/** The same with main a workspace slot too: main's stops and dividers, right, then the bottom's
 *  area stop and the Agents dock. */
export const MAIN_RIGHT_SLOT_LANDMARK_ORDER: readonly LandmarkStop[] = MAIN_SLOT_LANDMARK_ORDER.map(
  (stop) => (stop === "pinned-edge" ? RIGHT_SLOT_STOP : stop),
);

const regions = new Map<LandmarkStop, HTMLElement>();
const lastFocus = new WeakMap<HTMLElement, Element>();
const parts = new Map<HTMLElement, LandmarkStop>();
const onlyOf = new WeakMap<HTMLElement, string>();
const entryOf = new WeakMap<HTMLElement, string>();
const entries = new Map<LandmarkStop, HTMLElement>();
const focusListeners = new Set<() => void>();
const notifyFocus = () => focusListeners.forEach((listener) => listener());

/** Calls `listener` whenever focus moves into or out of a stop or a part, until the returned
 *  unsubscribe is called. Read where it is with `focusedLandmarkStop`. */
export function subscribeLandmarkFocus(listener: () => void): () => void {
  focusListeners.add(listener);
  return () => void focusListeners.delete(listener);
}

interface LandmarkOptions {
  /** The stop is just the elements inside its element that match this. */
  only?: string;
  /** Entering the stop focuses the first shown element that matches this. */
  entry?: string;
}

/** Registers `el` as `stop` until the returned unregister is called. */
export function registerLandmark(
  stop: LandmarkStop,
  el: HTMLElement,
  { only, entry }: LandmarkOptions = {},
): () => void {
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (target instanceof Element && innermostOf(target) === el) lastFocus.set(el, target);
    notifyFocus();
  };
  regions.set(stop, el);
  if (only) onlyOf.set(el, only);
  if (entry) entryOf.set(el, entry);
  el.addEventListener("focusin", onFocusIn);
  el.addEventListener("focusout", notifyFocus);
  return () => {
    el.removeEventListener("focusin", onFocusIn);
    el.removeEventListener("focusout", notifyFocus);
    onlyOf.delete(el);
    entryOf.delete(el);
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
    notifyFocus();
  };
  parts.set(part, stop);
  part.addEventListener("focusin", onFocusIn);
  part.addEventListener("focusout", notifyFocus);
  return () => {
    part.removeEventListener("focusin", onFocusIn);
    part.removeEventListener("focusout", notifyFocus);
    if (parts.get(part) === stop) parts.delete(part);
  };
}

/** A ref that registers its element as `stop` while `present`, with `entry` as its entry. */
export function useLandmark(
  stop: LandmarkStop,
  present = true,
  entry?: string,
): (el: HTMLElement | null) => void {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(
    () => (present && el ? registerLandmark(stop, el, { entry }) : undefined),
    [stop, el, present, entry],
  );
  return setEl;
}

/** Registers `el` as `stop`'s entry, drawn outside its element, until the returned unregister is
 *  called: focus in it is the stop's, and entering the stop focuses it first while it shows. */
export function registerLandmarkEntry(stop: LandmarkStop, el: HTMLElement): () => void {
  const unpart = registerLandmarkPart(stop, el);
  entries.set(stop, el);
  return () => {
    unpart();
    if (entries.get(stop) === el) entries.delete(stop);
  };
}

/** Moves focus to the next stop (`1`) or the previous one (`-1`) in `order` from the one holding
 *  focus; from outside every stop, to the first or the last. False with no stop to go to. */
export function focusLandmark(
  step: 1 | -1,
  order: readonly LandmarkStop[] = LANDMARK_ORDER,
): boolean {
  // An area stop the order names keeps its place there; the rest go where the order says.
  const areas = [...regions.keys()].filter(
    (stop) => stop.startsWith("area:") && !order.includes(stop),
  );
  const stops = order.includes(AREA_STOPS)
    ? order.flatMap((stop) => (stop === AREA_STOPS ? areas : [stop]))
    : order.flatMap((stop) =>
        stop === (order.includes("dividers") ? "dividers" : "tiles") ? [stop, ...areas] : [stop],
      );
  const shown = stops.flatMap((stop) => {
    const el = regions.get(stop);
    return el && stopShown(stop, el) ? [el] : [];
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
  return !!el && stopShown(stop, el) && enter(el);
}

/** Whether `stop` (drawn by `region`) can take focus: its region shows, or its entry does (a
 *  slot's label at rest, with nothing under it to show). */
function stopShown(stop: LandmarkStop, region: HTMLElement): boolean {
  const entry = entries.get(stop);
  return isShown(region) || (!!entry && isShown(entry));
}

/** The stop holding focus, a part's included, or null outside every stop. */
export function focusedLandmarkStop(): LandmarkStop | null {
  const active = document.activeElement;
  const region = active ? innermostOf(active) : null;
  if (!region) return null;
  for (const [stop, el] of regions) if (el === region) return stop;
  return null;
}

/** The innermost shown stop holding `el`, or null; in a part, the stop that draws it. */
function innermostOf(el: Element): HTMLElement | null {
  const inner = innermostRegionOf(el);
  // A part drawn inside another stop's element (the file area's tabs, in the title bar) is the
  // more particular stop.
  for (const [part, stop] of parts) {
    const region = regions.get(stop);
    if (part.contains(el) && region && stopShown(stop, region) && (!inner || inner.contains(part)))
      return region;
  }
  return inner;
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

/** The parts drawn outside `region`, for the stop it is. */
function partsOf(region: HTMLElement): HTMLElement[] {
  const stop = [...regions].find(([, el]) => el === region)?.[0];
  return stop === undefined ? [] : [...parts].filter(([, of]) => of === stop).map(([part]) => part);
}

/** Focuses `region`'s first shown entry when it has one, else where focus last was in it, else `region` itself (the first shown of its `only`
 *  elements when it has them); false if none took it. A last focus that a stop registered since
 *  inside `region` holds is that stop's, not this. */
function enter(region: HTMLElement): boolean {
  const outside = [...regions].find(([, el]) => el === region)?.[0];
  const own = outside !== undefined ? entries.get(outside) : undefined;
  if (own && isShown(own)) {
    own.focus();
    if (document.activeElement === own) return true;
  }
  const entry = entryOf.get(region);
  // An entry can be in a part of the stop drawn outside its element (the file area's tabs).
  const first =
    entry &&
    [region, ...partsOf(region)]
      .flatMap((root) => [...root.querySelectorAll<HTMLElement>(entry)])
      .find(isShown);
  if (first) {
    first.focus();
    if (document.activeElement === first) return true;
  }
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
