// SPDX-License-Identifier: MIT
import { useLayoutEffect, useState } from "react";

/** The face's side in px: 20 under 360px of chat, 28 up to 640px, else 48. */
export type ChatFaceSize = 20 | 28 | 48;

/** The face a chat of this width draws beside each message. */
export function chatFaceSize(width: number): ChatFaceSize {
  if (width < 360) return 20;
  if (width <= 640) return 28;
  return 48;
}

/** The face size for the width of `el` (the chat's own box, not the window), kept as it resizes. */
export function useChatFaceSize(el: HTMLElement | null): ChatFaceSize {
  const [size, setSize] = useState<ChatFaceSize>(28);
  useLayoutEffect(() => {
    if (!el) return;
    // A chat not laid out (hidden, or not yet) has no width to go by: keep the face it has.
    const measure = (width: number) => width > 0 && setSize(chatFaceSize(width));
    measure(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const box = entries.at(-1)?.contentRect;
      if (box) measure(box.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return size;
}
