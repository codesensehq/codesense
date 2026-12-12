// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

/** Whether `frame` is laid out on screen: false while it or an ancestor is
 *  `display:none` (an inactive kept-alive tab, a collapsed section) or it has no
 *  area. True where the browser can't tell.
 *
 *  An IntersectionObserver alone is not enough: it reports a change of intersection, and a
 *  frame first seen with no area (a tile body mounted before it is placed) still intersects
 *  once it has one, so no second report comes. A ResizeObserver hears the area arrive. */
export function useFrameShown(frame: HTMLIFrameElement | null): boolean {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    if (!frame) return;
    const sized = (rect: { width: number; height: number }) => rect.width > 0 && rect.height > 0;
    const observers: Array<{ disconnect(): void }> = [];
    if (typeof IntersectionObserver === "function") {
      const observer = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setShown(sized(entry.boundingClientRect));
      });
      observer.observe(frame);
      observers.push(observer);
    }
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(() => setShown(sized(frame.getBoundingClientRect())));
      observer.observe(frame);
      observers.push(observer);
    }
    return () => observers.forEach((observer) => observer.disconnect());
  }, [frame]);
  return shown;
}
