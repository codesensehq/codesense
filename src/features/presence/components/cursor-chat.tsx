// SPDX-License-Identifier: MIT
/**
 * The chat at an agent's cursor (C1–C4, C12): a small window onto the person's own Inbox thread
 * with that agent, never a second conversation. Collapsed, beside the cursor while the agent says
 * a line, it already reads as a chat: the agent's face and name, its latest line and a reply box,
 * taking no focus. A click, or typing in the box, opens it where it is, still (docked).
 * Open, it shows the thread's last few messages
 * (the rest as "N earlier messages in the Inbox"), says plainly that it is the Inbox thread, and
 * links to it. A reply goes out exactly as the Inbox composer sends it (`sendAgentChat`, the same
 * thread key, so it shows in both at once), and is marked "at the cursor" in the Inbox once
 * stored, as is each line shown here. Showing the agent's lines here reads them there too.
 *
 * Chatting never blocks the agent: a message reaches it at its next step, it answers without
 * stopping, and closing the chat changes nothing. Opened by a click, its input takes focus because
 * the person clicked; Esc collapses it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ChevronUp } from "lucide-react";

import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useAgentChat } from "@/features/inbox/hooks/use-agent-chat";
import { HUMAN, chatPendingScope } from "@/features/inbox/model";
import { sendAgentChat } from "@/features/inbox/send-agent-chat";
import type { ConversationMessage } from "@/features/inbox/api";
import { revealSlot } from "@/features/shell/slots/reveal-slot";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { seenSends, usePendingSends, type PendingSend } from "@/shared/lib/pending-sends";
import { markInboxMessageRead, presencePause, presenceResume } from "@/tauri/commands";

import { MessageBody } from "@/features/inbox/components/primitives";

import { markAtCursor } from "../lib/at-cursor";
import type { ChatAt } from "../lib/cursor-chat-open";
import type { ChatOpener } from "../lib/cursor-chat-open";
import { followAgent } from "../lib/presence-follow";
import { usePresenceStore } from "../lib/presence-store";
import type { PresenceItem } from "../lib/presence-item";

type AgentFace = PresenceItem["persona"]["face"];

/** How many of the thread's newest messages the chat shows. */
const SHOWN = 4;
/** Its least gap to the window's edges. */
const GAP = 8;

/** Places `el` with its top-left at `left`, `top`, kept whole inside the window. */
function placeInWindow(el: HTMLElement, left: number, top: number): void {
  el.style.left = `${Math.max(GAP, Math.min(left, window.innerWidth - GAP - el.offsetWidth))}px`;
  el.style.top = `${Math.max(GAP, Math.min(top, window.innerHeight - GAP - el.offsetHeight))}px`;
}
type Point = { x: number; y: number };
/** The chat's face. */
const FACE_PX = 26;

const clockOf = (ms: number) =>
  Number.isFinite(ms)
    ? new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : "";

/** An HTML message: a card, never shown as its source. */
const isCard = (m: ConversationMessage) => m.contentType === "html";

/** A line's words as a short line shows them: a card's own preview, or that it is a card. */
export function wordsOf(
  m: { contentType?: ConversationMessage["contentType"]; summary: string | null; text: string },
  name: string,
): string {
  const summary = m.summary?.trim();
  if (m.contentType === "html")
    return summary || `${name} sent you a card. Open the chat to answer it.`;
  return summary || m.text;
}

/** One line of the chat: a stored message, or the person's send not stored yet. */
export type Line =
  | { kind: "message"; m: ConversationMessage }
  | { kind: "pending"; send: PendingSend };

export function CursorChat({
  item,
  tip,
  color,
  open,
  quiet = false,
  opener = "cursor",
  avoid = null,
  at = null,
  minimized = false,
  onMove,
  onMinimize,
  onOpen,
  onClose,
}: {
  item: PresenceItem;
  /** The cursor's tip it sits beside, in window coordinates: the live tip while collapsed, the
   *  tip where the person opened it once open (it stays there, still, while the cursor works). */
  tip: Point;
  /** The agent's colour, as `--cs-agent-c`. */
  color: CSSProperties;
  /** Open: the whole chat, docked. Collapsed: the latest line and a reply box. */
  open: boolean;
  /** At home, done: a quieter bubble (C10). */
  quiet?: boolean;
  /** What opened it: from the edge face (its cursor elsewhere), its header offers Follow. */
  opener?: ChatOpener;
  /** The box the agent is working on, on screen: the chat keeps clear of it. */
  avoid?: DOMRect | null;
  /** Where the person dragged it, when they did. */
  at?: ChatAt | null;
  /** Minimised to its header strip. */
  minimized?: boolean;
  /** The person dragged it here. */
  onMove?: (at: ChatAt) => void;
  /** The person minimised it, or restored it. */
  onMinimize?: (minimized: boolean) => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const chat = useAgentChat(item.session, getActiveTeamKey());
  const paused = usePresenceStore((s) => s.bySession[item.session]?.paused ?? false);
  // Only the person pauses or resumes (C11): the agent stops taking steps, and can still chat.
  const setPaused = (pause: boolean) =>
    void (pause ? presencePause(item.session) : presenceResume(item.session))
      .then(() =>
        usePresenceStore.getState().apply({
          kind: "view-action",
          phase: pause ? "paused" : "resumed",
          by: { agent: item.persona.name, session: item.session },
          at: Date.now(),
        }),
      )
      .catch(() => {});
  const name = item.persona.name;
  const conversation = chat.conversation;
  const scope = chatPendingScope(chat.threadKey);
  const seen = useMemo(
    () =>
      seenSends(
        conversation,
        (m) => m.id,
        (m) => m.clientId,
      ),
    [conversation],
  );
  const pending = usePendingSends(scope, seen);
  // Minimised, it shows no lines (and reads none): its strip names the latest one.
  const shown = useMemo(
    () => (minimized ? [] : conversation.slice(open ? -SHOWN : -1)),
    [conversation, minimized, open],
  );
  const latestLine = conversation.at(-1);
  const unread = conversation.some((m) => m.unread && m.from !== HUMAN);
  const earlier = conversation.length - shown.length;
  const lines: Line[] = [
    ...shown.map((m): Line => ({ kind: "message", m })),
    ...(open ? pending.map((send): Line => ({ kind: "pending", send })) : []),
  ];
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const team = chat.team ?? chat.home;

  // What shows here is read and marked as seen at the cursor, in the Inbox too: once each.
  const marked = useRef(new Set<string>());
  useEffect(() => {
    for (const m of shown) {
      const key = `${m.team.org}:${m.team.team}:${m.id}`;
      if (m.from === HUMAN || marked.current.has(key)) continue;
      marked.current.add(key);
      markAtCursor(m.team, m.id);
      if (m.unread) void markInboxMessageRead(m.team, m.id).catch(() => marked.current.delete(key));
    }
  }, [shown]);

  const send = () => {
    const body = text.trim();
    if (!body || !chat.sendTo) return;
    setText("");
    setSent(true);
    sendAgentChat({
      threadKey: chat.threadKey,
      to: chat.sendTo,
      text: body,
      messages: chat.teamMessages,
      fallbackTeam: team,
      team: chat.team,
      onStored: (id) => markAtCursor(team, id),
    });
  };

  const openInbox = () => {
    const last = conversation.at(-1);
    revealSlot("right-pane", {
      surface: "inbox",
      intent: {
        ...(last ? last.team : (team ?? {})),
        ...(last?.conversation ? { conversation: last.conversation } : {}),
        ...(last ? { messageId: last.id } : {}),
        focusComposer: false,
      },
    });
  };

  return (
    <CursorChatView
      session={item.session}
      name={name}
      task={item.context.task}
      face={item.persona.face}
      tip={tip}
      color={color}
      open={open}
      quiet={quiet}
      avoid={avoid}
      pinned={at}
      minimized={minimized}
      stripLine={latestLine ? wordsOf(latestLine, name) : null}
      unread={unread}
      onMove={onMove}
      onMinimize={onMinimize}
      paused={paused}
      onPause={() => setPaused(true)}
      onResume={() => setPaused(false)}
      onFollow={opener === "edge" ? () => followAgent(item.session) : undefined}
      lines={lines}
      earlier={earlier}
      sent={sent}
      text={text}
      onText={setText}
      onSend={send}
      onOpen={onOpen}
      onClose={onClose}
      onOpenInbox={openInbox}
    />
  );
}

/** The chat as drawn: what `CursorChat` gives it from the Inbox thread. */
export function CursorChatView({
  session,
  name,
  task,
  face,
  tip,
  color,
  open,
  quiet = false,
  avoid = null,
  pinned = null,
  minimized = false,
  stripLine = null,
  unread = false,
  onMove,
  onMinimize,
  paused = false,
  onPause,
  onResume,
  onFollow,
  lines,
  earlier,
  sent,
  text,
  onText,
  onSend,
  onOpen,
  onClose,
  onOpenInbox,
  autoFocus = true,
}: {
  session: string;
  name: string;
  task: string | null;
  face: AgentFace;
  tip: Point;
  color: CSSProperties;
  open: boolean;
  quiet?: boolean;
  avoid?: DOMRect | null;
  /** Where the person dragged it: it sits there, kept in the window. */
  pinned?: ChatAt | null;
  /** Shrunk to its header strip: face, name, the latest line and an unread dot. */
  minimized?: boolean;
  stripLine?: string | null;
  unread?: boolean;
  onMove?: (at: ChatAt) => void;
  onMinimize?: (minimized: boolean) => void;
  /** The person paused this agent: the header offers Resume. */
  paused?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  /** Its cursor is elsewhere: the header offers Follow. */
  onFollow?: () => void;
  lines: readonly Line[];
  /** How many of the thread's messages it leaves to the Inbox. */
  earlier: number;
  /** The person sent from here: the status line shows. */
  sent: boolean;
  text: string;
  onText: (text: string) => void;
  onSend: () => void;
  onOpen: () => void;
  onClose: () => void;
  onOpenInbox: () => void;
  /** Opened, its input takes focus (the person clicked to open it); off for a still render. */
  autoFocus?: boolean;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // In the window's layer, never a tile's: below and right of the tip, kept whole in the window.
  // Measured once drawn: near the bottom it flips above the cursor, near the right edge it slides
  // left; opening it (taller, wider) measures it again.
  // Placed again only when where it goes changes, or when its own size does (a line arrives, the
  // reply box grows): never on every render, which measured it at each presence update.
  const avoidKey = avoid ? `${avoid.left},${avoid.top},${avoid.right},${avoid.bottom}` : "";
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = () => {
      // Dragged: where the person put it, whole in the window.
      if (pinned) {
        placeInWindow(el, pinned.left, pinned.top);
        return;
      }
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const right = window.innerWidth - GAP;
      const bottom = window.innerHeight - GAP;
      const below = tip.y + 36;
      const top = below + h <= bottom ? below : tip.y - h - GAP;
      const left = Math.max(GAP, Math.min(tip.x + 14, right - w));
      let y = Math.max(GAP, Math.min(top, bottom - h));
      // Clear of the box the agent works on (C8): below it when that fits, else above it.
      if (
        avoid &&
        left < avoid.right &&
        left + w > avoid.left &&
        y < avoid.bottom &&
        y + h > avoid.top
      ) {
        const under = avoid.bottom + GAP;
        const over = avoid.top - h - GAP;
        y = under + h <= bottom ? under : over >= GAP ? over : y;
      }
      el.style.left = `${left}px`;
      el.style.top = `${y}px`;
      el.dataset.flipped = top < below ? "true" : "false";
    };
    place();
    window.addEventListener("resize", place);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(el);
    return () => {
      window.removeEventListener("resize", place);
      observer?.disconnect();
    };
    // `avoidKey` stands for `avoid`'s box; `pinned` for its two numbers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tip.x, tip.y, avoidKey, pinned?.left, pinned?.top, open, minimized]);
  // Dragged by its header (or its strip): it follows the pointer, kept in the window, and stays
  // where it is let go. A press on a header button is that button's; a strip pressed without a
  // move restores the chat. A drag cut short by unmounting removes its listeners too.
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
  const drag = (e: React.PointerEvent<HTMLElement>) => {
    const el = box.current;
    if (!el || !onMove || e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const from = { x: e.clientX, y: e.clientY };
    const start = { left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0 };
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - from.x;
      const dy = ev.clientY - from.y;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      el.dataset.dragging = "";
      placeInWindow(el, start.left + dx, start.top + dy);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      delete el.dataset.dragging;
      endDrag.current = null;
    };
    const up = () => {
      stop();
      if (moved) onMove({ left: parseFloat(el.style.left), top: parseFloat(el.style.top) });
      else if (minimized) onMinimize?.(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    endDrag.current = stop;
  };
  // Opened by the person's click: the input takes focus. Collapsed, nothing does.
  useEffect(() => {
    if (open && autoFocus) input.current?.focus();
  }, [open, autoFocus]);
  return (
    <div
      className="cs-cursor-chat"
      role={open ? "dialog" : "group"}
      aria-label={`Chat with ${name}`}
      data-cursor-chat={session}
      data-open={open ? "" : undefined}
      data-minimized={minimized ? "" : undefined}
      data-quiet={quiet ? "" : undefined}
      ref={box}
      style={{ ...color, left: tip.x + 14, top: tip.y + 36 }}
      // Collapsed, a click anywhere on it opens it; the box's own focus does too.
      onClick={open ? undefined : onOpen}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div
        className="cs-cursor-chat-head"
        data-drag-handle={open && onMove ? "" : undefined}
        onPointerDown={open ? drag : undefined}
      >
        <AgentFaceView face={face} size={FACE_PX} />
        <span className="who">
          <b>{name}</b>
          {minimized
            ? stripLine && <span data-strip-line="">{stripLine}</span>
            : task && <span>{task}</span>}
        </span>
        {minimized && unread && (
          <span className="cs-cursor-chat-unread" role="img" aria-label="Unread" />
        )}
        <span className="sp" />
        {open && minimized && (
          <button
            type="button"
            className="ib"
            aria-label="Close (Esc)"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
          >
            <ChevronUp size={12} aria-hidden />
          </button>
        )}
        {open && !minimized && (
          <>
            {onFollow && (
              <button type="button" className="ib" onClick={onFollow}>
                Follow
              </button>
            )}
            {(paused ? onResume : onPause) && (
              // The person's alone: the agent never pauses or resumes itself (C11).
              <button
                type="button"
                className="ib"
                data-chat-pause={paused ? "resume" : "pause"}
                aria-pressed={paused}
                onClick={paused ? onResume : onPause}
              >
                {paused ? "Resume" : "Pause"}
              </button>
            )}
            <button
              type="button"
              className="ib"
              title="Open this thread in the Inbox"
              onClick={onOpenInbox}
            >
              Inbox
            </button>
            {onMinimize && (
              // Shrinks it to its strip, docked where it is, its tether still running.
              <button
                type="button"
                className="ib"
                aria-label="Minimise"
                onClick={(e) => {
                  e.stopPropagation();
                  onMinimize(true);
                }}
              >
                –
              </button>
            )}
            <button
              type="button"
              className="ib"
              aria-label="Collapse (Esc)"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
            >
              <ChevronUp size={12} aria-hidden />
            </button>
          </>
        )}
      </div>
      {open && (
        <div className="cs-cursor-chat-chip">
          Your Inbox thread with {name} · replies land in both
        </div>
      )}
      <div className="cs-cursor-chat-msgs" aria-live="polite">
        {open && earlier > 0 && (
          <span className="earlier">
            {earlier} earlier {earlier === 1 ? "message" : "messages"} in the Inbox
          </span>
        )}
        {lines.map((line) =>
          line.kind === "message" ? (
            <div
              key={`m:${line.m.team.org}:${line.m.id}`}
              className={`m ${line.m.from === HUMAN ? "me" : "ag"}${isCard(line.m) && open ? " card" : ""}`}
              data-mid={line.m.id}
            >
              {isCard(line.m) && open ? (
                // An HTML card (C6, D86): drawn as the Inbox draws it, live and sandboxed, through
                // the same bridge and action gate; it is the Inbox's own message, so an answer
                // here is an answer there.
                <MessageBody m={line.m} liveDashboards />
              ) : (
                wordsOf(line.m, name)
              )}
              <span className="t">{clockOf(line.m.createdAtMs)}</span>
            </div>
          ) : (
            <div key={`p:${line.send.clientId}`} className="m me" data-send={line.send.status}>
              {line.send.text}
              <span className="t">
                {line.send.status === "failed"
                  ? `Not sent: ${line.send.error ?? "it did not go out"}`
                  : "Sending…"}
              </span>
            </div>
          ),
        )}
      </div>
      {open && sent && (
        <div className="cs-cursor-chat-sent">Sent · {name} reads it at its next step</div>
      )}
      <div className="cs-cursor-chat-compose">
        <textarea
          ref={input}
          rows={1}
          value={text}
          aria-label={`Reply to ${name}`}
          placeholder={`Reply to ${name}…`}
          // Typing in the collapsed box opens the chat, docked where it is.
          onFocus={open ? undefined : onOpen}
          onChange={(e) => onText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              onSend();
            }
          }}
        />
        <button type="button" className="send" aria-label="Send" onClick={onSend}>
          ➤
        </button>
      </div>
    </div>
  );
}
