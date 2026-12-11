// SPDX-License-Identifier: MIT
/**
 * Which of a column tab bar's tabs fold into its "+N", from what fits (`foldToFit`): each drawn
 * pill's natural width, measured as it draws and kept while it is folded, against the room its
 * lane leaves them. The active tab never folds; the others fold last first, before any would
 * clip. A change in the lane's width or a drawn pill's decides again, so the bar follows its
 * column as a divider or a slot is dragged.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import { isMiddleTruncated } from "../components/middle-truncate";
import { TEXT_XS_CHAR_W } from "./tile-chrome-fit";
import { foldToFit } from "./top-row-fold";

/** What "+N ⌄" takes before it is measured. */
const FOLD_GUESS_PX = 44;

/** What the active pill keeps at least (it truncates down to it), and what ⋯ and the hide button
 *  take before they are measured. */
const ACTIVE_FLOOR_PX = 72;
const ICON_BUTTON_GUESS_PX = 24;

export interface ColumnFoldRefs {
  /** The pills' and "+N"'s room: its width is what they may take. */
  lane: RefObject<HTMLElement | null>;
  /** The drawn pills, in tab order, as its children. */
  list: RefObject<HTMLElement | null>;
  /** "+N", while it draws. */
  fold: RefObject<HTMLElement | null>;
  /** A control that sits in the lane after "+N" (a tile bar's "+"): its width and one gap come off
   *  the room. */
  after?: RefObject<HTMLElement | null>;
}

/** The keys that fold into "+N", in tab order. `keys` null folds nothing. */
export function useColumnFold(
  keys: readonly string[] | null,
  activeKey: string,
  refs: ColumnFoldRefs,
  gap: number,
): readonly string[] {
  const widths = useRef(new Map<string, number>());
  const foldWidth = useRef(FOLD_GUESS_PX);
  const [folded, setFolded] = useState<readonly string[]>([]);
  // Bumped when the lane or a drawn pill changes size, so the fit is decided again.
  const [measure, setMeasure] = useState(0);
  const on = keys !== null;
  const shown = on ? keys.filter((key) => !folded.includes(key)) : [];
  const keysKey = keys?.join("\n") ?? null;

  useLayoutEffect(() => {
    const lane = refs.lane.current;
    const list = refs.list.current;
    if (!keys || !lane || !list) return;
    ([...list.children] as HTMLElement[]).forEach((el, i) => {
      const key = shown[i];
      if (key !== undefined) widths.current.set(key, naturalWidth(el));
    });
    if (refs.fold.current) foldWidth.current = refs.fold.current.getBoundingClientRect().width;
    // A lane with no room to measure against (not laid out, or hidden) folds nothing.
    const after = refs.after?.current;
    const taken = after ? after.getBoundingClientRect().width + gap : 0;
    const next =
      lane.clientWidth > 0
        ? foldedKeys({
            keys,
            activeKey,
            widths: widths.current,
            room: lane.clientWidth - taken,
            gap,
            foldWidth: foldWidth.current,
          })
        : [];
    if (next.length !== folded.length || next.some((key, i) => key !== folded[i])) {
      setFolded(next);
    }
    // `keysKey` stands for `keys` and `shown`, new arrays on every render; `measure` moves when
    // the lane or a drawn pill resizes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keysKey, activeKey, folded, measure]);

  // Observed again only when the drawn pills change. A new observer reports every element once on
  // `observe`, so re-observing on `measure` would bump it again: a re-render every frame.
  useEffect(() => {
    const lane = refs.lane.current;
    const list = refs.list.current;
    if (!on || !lane || !list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setMeasure((n) => n + 1));
    observer.observe(lane);
    for (const el of list.children) observer.observe(el);
    return () => observer.disconnect();
  }, [on, refs, shown.length]);

  return on ? folded : [];
}

/** The keys that fold, in tab order, given each pill's natural width (a key not measured yet
 *  shows, so it can be). */
export function foldedKeys({
  keys,
  activeKey,
  widths,
  room,
  gap,
  foldWidth,
}: {
  keys: readonly string[];
  activeKey: string;
  widths: ReadonlyMap<string, number>;
  room: number;
  gap: number;
  foldWidth: number;
}): string[] {
  const shows = new Set(
    foldToFit({
      widths: keys.map((key) => widths.get(key) ?? null),
      active: keys.indexOf(activeKey),
      room,
      gap,
      foldWidth,
    }),
  );
  return keys.filter((_, i) => !shows.has(i));
}

/** A pill's width as it would draw with room: its own, plus what its truncated name hides. */
function naturalWidth(el: HTMLElement): number {
  let hidden = 0;
  // A middle-truncated name has dropped characters from its text, so its own scroll width no
  // longer says how long it is: its full text does.
  for (const name of el.querySelectorAll<HTMLElement>("[data-fit-text]")) {
    if (!isMiddleTruncated(name)) continue;
    const full = (name.dataset.fitText ?? "").length * TEXT_XS_CHAR_W;
    hidden += Math.max(0, name.scrollWidth - name.clientWidth, full - name.clientWidth);
  }
  return el.getBoundingClientRect().width + hidden;
}

export interface HideFitRefs {
  /** The bar as a whole: its width is the room. */
  bar: RefObject<HTMLElement | null>;
  /** "+N", ⋯ and the hide button, while each draws. */
  fold: RefObject<HTMLElement | null>;
  more: RefObject<HTMLElement | null>;
  hide: RefObject<HTMLElement | null>;
}

/** Whether a column bar's hide button moves into its ⋯ menu: when the bar's room no longer holds
 *  the active pill at its floor, "+N", ⋯ and the hide button together. Each control's width is
 *  measured as it draws and kept while it is not drawn, so the answer does not flip as the button
 *  leaves the row. `on` false (the bar has no hide button) is never. */
export function useHideInMenu(on: boolean, refs: HideFitRefs, gap: number): boolean {
  const widths = useRef({
    fold: FOLD_GUESS_PX,
    more: ICON_BUTTON_GUESS_PX,
    hide: ICON_BUTTON_GUESS_PX,
  });
  const [inMenu, setInMenu] = useState(false);
  useLayoutEffect(() => {
    const bar = refs.bar.current;
    if (!on || !bar) return;
    const decide = () => {
      for (const name of ["fold", "more", "hide"] as const) {
        const el = refs[name].current;
        if (el) widths.current[name] = el.getBoundingClientRect().width;
      }
      const style = getComputedStyle(bar);
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const { fold, more, hide } = widths.current;
      const needed = padding + ACTIVE_FLOOR_PX + fold + more + hide + gap * 3;
      setInMenu(bar.clientWidth < needed);
    };
    decide();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(decide);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [on, refs, gap]);
  return on && inMenu;
}
