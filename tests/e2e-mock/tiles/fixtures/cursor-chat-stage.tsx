// SPDX-License-Identifier: MIT
// A stage for the chat at an agent's cursor: the real view, drawn in the running app (its theme
// tokens and styles), over the backdrops a page may put under it. A spec imports this module in
// the page and calls `stage()`.
import { createElement, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";

import { CursorChatView, type Line } from "@/features/presence/components/cursor-chat";
import { applyTheme } from "@/themes/runtime";
import type { AppTheme } from "@/themes";

const at = (h: number, m: number) => new Date(2026, 11, 10, h, m).getTime();
const message = (id: number, from: string, text: string, createdAtMs: number) =>
  ({
    kind: "message",
    m: {
      id,
      team: { org: "acme", team: "web" },
      from,
      fromName: from,
      to: from === "human" ? "team/atlas" : "human",
      toName: null,
      toRole: null,
      text,
      contentType: null,
      createdAtMs,
      archivedAtMs: null,
      inReplyTo: null,
      via: null,
      replyTo: null,
      summary: null,
      unread: false,
      delivery: null,
      kind: "message",
    },
  }) as unknown as Line;

const THREAD: Line[] = [
  message(1, "team/atlas", "The bank feed is in. I'm matching it against the Q4 invoices now.", at(9, 2)),
  message(2, "human", "Thanks. Flag anything over £500.", at(9, 3)),
  message(3, "team/atlas", "Three invoices don't match the bank feed. I've marked them in orange. Want me to chase the vendors?", at(9, 6)),
];

/** A busy page: stripes, blobs and small type in many colours. */
const BUSY = [
  "radial-gradient(circle at 20% 30%, #ff3b30 0 60px, transparent 61px)",
  "radial-gradient(circle at 70% 60%, #34c759 0 80px, transparent 81px)",
  "radial-gradient(circle at 40% 80%, #0a84ff 0 50px, transparent 51px)",
  "repeating-linear-gradient(45deg, #ffd60a 0 12px, #1c1c1e 12px 24px, #ffffff 24px 36px, #af52de 36px 48px)",
].join(", ");

export type Backdrop = "white" | "black" | "busy";
const BACKDROPS: Record<Backdrop, string> = { white: "#ffffff", black: "#000000", busy: BUSY };

/**
 * Covers the window with three panels (white, black, busy), and in each draws the chat collapsed
 * (top) and open (below), as the cursor layer would. The app's theme is `scheme`.
 */
export function stage(scheme: "light" | "dark"): void {
  // The app's own theme, in `scheme`, as the person's appearance setting applies it.
  applyTheme((document.documentElement.dataset.appTheme ?? "codesense") as AppTheme, scheme);
  document.getElementById("cursor-chat-stage")?.remove();
  const host = document.createElement("div");
  host.id = "cursor-chat-stage";
  Object.assign(host.style, { position: "fixed", inset: "0", zIndex: "30", display: "flex" });
  document.body.appendChild(host);
  const width = window.innerWidth / 3;
  const panels = (Object.keys(BACKDROPS) as Backdrop[]).map((name, i) => {
    const panel = document.createElement("div");
    panel.dataset.backdrop = name;
    Object.assign(panel.style, { flex: "1", background: BACKDROPS[name] });
    host.appendChild(panel);
    return { name, left: i * width };
  });
  const root = document.createElement("div");
  document.body.appendChild(root);
  root.id = "cursor-chat-stage-chats";
  const noop = () => {};
  const chats = panels.flatMap(({ name, left }) =>
    [false, true].map((open) =>
      createElement(
        "div",
        { key: `${name}:${open}`, "data-stage": `${name}:${open ? "open" : "collapsed"}` },
        createElement(CursorChatView, {
          session: `${name}-${open ? "open" : "collapsed"}`,
          name: "Atlas",
          task: "Reconcile the Q4 invoices",
          face: { kind: "mark", text: "AT", color: "#2a9d8f" },
          tip: { x: left + 24, y: open ? 230 : 24 },
          color: { "--cs-agent-c": "#2a9d8f" } as CSSProperties,
          open,
          lines: open ? THREAD : THREAD.slice(-1),
          earlier: open ? 9 : 0,
          sent: open,
          text: "",
          onText: noop,
          onSend: noop,
          onOpen: noop,
          onClose: noop,
          onOpenInbox: noop,
          autoFocus: false,
        }),
      ),
    ),
  );
  createRoot(root).render(chats);
}
