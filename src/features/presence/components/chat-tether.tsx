// SPDX-License-Identifier: MIT
/**
 * The tether from an agent's docked chat to its cursor (C8): a thin dashed line in the agent's
 * colour, from the nearest point of the chat's edge to the pointer's tip, followed every frame as
 * the cursor keeps working. It takes no input and hides while the cursor isn't drawn or sits over
 * the chat.
 */
import { useEffect, useRef, type CSSProperties } from "react";
import { createPortal } from "react-dom";

export function ChatTether({ session, color }: { session: string; color: CSSProperties }) {
  const line = useRef<SVGLineElement>(null);
  useEffect(() => {
    let frame = 0;
    // What is drawn now: the line is written only when it changes, so a still cursor costs a
    // read per frame and no style or layout work.
    let drawn = "";
    const draw = (
      el: SVGLineElement,
      next: string,
      at?: Record<"x1" | "y1" | "x2" | "y2", number>,
    ) => {
      if (next === drawn) return;
      drawn = next;
      el.style.visibility = at && next !== "inside" ? "visible" : "hidden";
      if (at) for (const [name, value] of Object.entries(at)) el.setAttribute(name, String(value));
    };
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const el = line.current;
      if (!el) return;
      const pointer = document.querySelector(
        `[data-agent-cursor="${CSS.escape(session)}"] .cs-agent-pointer`,
      );
      const chat = document.querySelector(`[data-cursor-chat="${CSS.escape(session)}"][data-open]`);
      if (!pointer || !chat) return draw(el, "hidden");
      // The tip: (1, 1) of the pointer's 14 × 18 box.
      const p = pointer.getBoundingClientRect();
      const tip = { x: p.left + p.width / 14, y: p.top + p.height / 18 };
      const box = chat.getBoundingClientRect();
      const from = {
        x: Math.max(box.left, Math.min(tip.x, box.right)),
        y: Math.max(box.top, Math.min(tip.y, box.bottom)),
      };
      if (from.x === tip.x && from.y === tip.y) return draw(el, "inside");
      draw(el, `${from.x},${from.y},${tip.x},${tip.y}`, {
        x1: from.x,
        y1: from.y,
        x2: tip.x,
        y2: tip.y,
      });
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [session]);
  return createPortal(
    <svg className="cs-chat-tether" aria-hidden data-chat-tether={session} style={color}>
      <line ref={line} style={{ visibility: "hidden" }} />
    </svg>,
    document.body,
  );
}
