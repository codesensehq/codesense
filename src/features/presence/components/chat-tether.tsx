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
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const el = line.current;
      if (!el) return;
      const pointer = document.querySelector(
        `[data-agent-cursor="${CSS.escape(session)}"] .cs-agent-pointer`,
      );
      const chat = document.querySelector(`[data-cursor-chat="${CSS.escape(session)}"][data-open]`);
      if (!pointer || !chat) {
        el.style.visibility = "hidden";
        return;
      }
      // The tip: (1, 1) of the pointer's 14 × 18 box.
      const p = pointer.getBoundingClientRect();
      const tip = { x: p.left + p.width / 14, y: p.top + p.height / 18 };
      const box = chat.getBoundingClientRect();
      const from = {
        x: Math.max(box.left, Math.min(tip.x, box.right)),
        y: Math.max(box.top, Math.min(tip.y, box.bottom)),
      };
      const inside = from.x === tip.x && from.y === tip.y;
      el.style.visibility = inside ? "hidden" : "visible";
      el.setAttribute("x1", String(from.x));
      el.setAttribute("y1", String(from.y));
      el.setAttribute("x2", String(tip.x));
      el.setAttribute("y2", String(tip.y));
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
