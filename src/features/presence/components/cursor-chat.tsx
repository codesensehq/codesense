// SPDX-License-Identifier: MIT
/**
 * The chat at an agent's cursor (C1–C4, C12): the person's one chat with that agent, shown at the
 * cursor as well as in the chat tile, never a second conversation. Collapsed, beside the cursor
 * while the agent says a line, it already reads as a chat: the agent's face and name, its latest
 * line and a reply box, taking no focus. A click, or focusing the box, opens it where it is, still
 * (docked).
 *
 * Open, it is the chat tile's own chat: the same `Conversation` (bubbles, media, GIFs, emoji) and
 * `Composer` (a box that grows, image attach, GIF, emoji, and ■ Interrupt while a turn runs), read
 * through the same view (`useAgentChatView`), in their compact form. A reply goes out exactly as
 * the tile sends it, on the same thread, and is marked "at the cursor" once stored, as is each of
 * the newest lines shown here. Showing the agent's lines here reads them in the tile too. Its CLI
 * stays in the chat tile.
 *
 * Chatting never blocks the agent: a message reaches it at its next step, it answers without
 * stopping, and closing the chat changes nothing. Opened by a click, its composer takes focus
 * because the person clicked; Esc there leaves the box, and Esc on the chat collapses it.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ChevronUp, createLucideIcon } from "lucide-react";

import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { useAgentTileInterrupt } from "@/features/viewer/components/agent-tile-body";
import { useAgentWaiting } from "@/features/viewer/lib/agent-waiting";
import { agentKeyOfHandle } from "@/features/viewer/lib/session-of-agent-key";
import { AgentChatStateContext } from "@/features/inbox/components/agent-chat-state";
import { InboxViewProvider } from "@/features/inbox/components/inbox-view-context";
import { Conversation } from "@/features/inbox/components/threads-lens";
import { useAgentChat } from "@/features/inbox/hooks/use-agent-chat";
import { useAgentStatusOf } from "@/features/viewer/hooks/use-agent-status-of";
import { agentStatusWords } from "@/shared/lib/terminal-dot-words";
import { useSubagentsOpen } from "@/shared/stores/agent-state-store";
import { useAgentChatView } from "@/features/inbox/hooks/use-agent-chat-view";
import { HUMAN } from "@/features/inbox/model";
import type { ConversationMessage } from "@/features/inbox/api";
import { ChromeIconButton } from "@/shared/components/chrome-icon-button";
import { revealSlot } from "@/features/shell/slots/reveal-slot";
import { getActiveTeamKey } from "@/shared/lib/team-key";
import {
  markInboxMessageRead,
  presencePause,
  presenceResume,
  type InboxTeam,
} from "@/tauri/commands";

import { markAtCursor } from "../lib/at-cursor";
import type { ChatAt } from "../lib/cursor-chat-open";
import type { ChatOpener } from "../lib/cursor-chat-open";
import { followAgent } from "../lib/presence-follow";
import { PresenceToggle } from "./presence-toggle";
import { usePresenceStore } from "../lib/presence-store";
import type { PresenceItem } from "../lib/presence-item";

type AgentFace = PresenceItem["persona"]["face"];

/** How many of the thread's newest messages an open chat shows at its foot, unscrolled: these are
 *  read and marked "at the cursor" as it opens. */
const SHOWN = 4;
/** Its least gap to the window's edges. */
const GAP = 8;

/** The pointer with pause bars: Pause driving. */
const PointerPause = createLucideIcon("pointer-pause", [
  [
    "path",
    {
      d: "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z",
      transform: "translate(-1.6 -1.6) scale(0.72)",
      key: "pointer",
    },
  ],
  ["path", { d: "M16 14v7", key: "bar-l" }],
  ["path", { d: "M21 14v7", key: "bar-r" }],
]);
/** The pointer with a play mark: Resume driving. */
const PointerPlay = createLucideIcon("pointer-play", [
  [
    "path",
    {
      d: "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z",
      transform: "translate(-1.6 -1.6) scale(0.72)",
      key: "pointer",
    },
  ],
  [
    "path",
    {
      d: "M15.5 14.2v6.6a.5.5 0 0 0 .77.42l5.1-3.3a.5.5 0 0 0 0-.84l-5.1-3.3a.5.5 0 0 0-.77.42z",
      key: "play",
    },
  ],
]);

/** Places `el` with its top-left at `left`, `top`, kept whole inside the window. */
function clampInWindow(el: HTMLElement, left: number, top: number): { left: number; top: number } {
  return {
    left: Math.max(GAP, Math.min(left, window.innerWidth - GAP - el.offsetWidth)),
    top: Math.max(GAP, Math.min(top, window.innerHeight - GAP - el.offsetHeight)),
  };
}
function placeInWindow(el: HTMLElement, left: number, top: number): void {
  const at = clampInWindow(el, left, top);
  el.style.left = `${at.left}px`;
  el.style.top = `${at.top}px`;
}
type Point = { x: number; y: number };
/** The chat's face. */
const FACE_PX = 26;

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

export function CursorChat({
  item,
  tip,
  color,
  open,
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
  // Only the person pauses or resumes driving (C11): the agent stops using their apps, and keeps
  // working and chatting.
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
  // What it is doing now, in the chat tile header's own words: one status source for both.
  const statusRows = useMemo(() => (chat.row ? [chat.row] : []), [chat.row]);
  const statusOf = useAgentStatusOf(statusRows);
  const subagents = useSubagentsOpen(item.session);
  const statusWord = chat.row ? agentStatusWords(statusOf(chat.row), subagents) : null;
  const onStored = useCallback((team: InboxTeam, id: number) => markAtCursor(team, id), []);
  const { view, marks } = useAgentChatView(chat, {
    drafts: `cursor:${chat.anchor}`,
    onStored,
  });
  // The chat tile's state for its chat: ■ Interrupt while a turn runs, as Esc does in the CLI.
  const waiting = useAgentWaiting(chat.row?.sessionId ?? item.session);
  const interrupt = useAgentTileInterrupt(agentKeyOfHandle(chat.handle) ?? "", !!waiting);
  const chatState = useMemo(() => ({ interrupt, waiting: null, lastMessages: null }), [interrupt]);

  // Minimised, it shows no lines (and reads none): its strip names the latest one.
  const shown = useMemo(
    () => (minimized ? [] : conversation.slice(open ? -SHOWN : -1)),
    [conversation, minimized, open],
  );
  const latestLine = conversation.at(-1);
  const unread = conversation.some((m) => m.unread && m.from !== HUMAN);
  const team = chat.team ?? chat.home;

  // What shows here is read and marked as seen at the cursor, in the chat tile too: once each.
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

  const openChat = () => {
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
    <InboxViewProvider value={view}>
      <AgentChatStateContext.Provider value={chatState}>
        <CursorChatView
          session={item.session}
          role={item.role}
          name={name}
          task={statusWord ?? item.context.task}
          face={item.persona.face}
          tip={tip}
          color={color}
          open={open}
          avoid={avoid}
          pinned={at}
          minimized={minimized}
          stripLine={latestLine ? wordsOf(latestLine, name) : null}
          latestLine={latestLine && latestLine.from !== HUMAN ? wordsOf(latestLine, name) : null}
          unread={unread}
          onMove={onMove}
          onMinimize={onMinimize}
          paused={paused}
          onPause={() => setPaused(true)}
          onResume={() => setPaused(false)}
          onFollow={opener === "edge" ? () => followAgent(item.session) : undefined}
          onOpen={onOpen}
          onClose={onClose}
          onOpenChat={openChat}
        >
          <Conversation
            thread={{ key: chat.threadKey, messages: conversation }}
            who={chat.handle}
            sessions={chat.roleSessions}
            request={null}
            defaultTo={chat.sendTo}
            quick
            compact
            marks={marks}
            empty={
              <div className="ibx-empty">
                <strong>No messages yet</strong>
              </div>
            }
          />
        </CursorChatView>
      </AgentChatStateContext.Provider>
    </InboxViewProvider>
  );
}

/** The chat as drawn: its header and placement around the chat tile's own chat (`children`). */
export function CursorChatView({
  session,
  role,
  name,
  task,
  face,
  tip,
  color,
  open,
  avoid = null,
  pinned = null,
  minimized = false,
  stripLine = null,
  latestLine = null,
  unread = false,
  onMove,
  onMinimize,
  paused = false,
  onPause,
  onResume,
  onFollow,
  onOpen,
  onClose,
  onOpenChat,
  autoFocus = true,
  children,
}: {
  session: string;
  /** The agent's role key: its header offers its presence toggle. */
  role?: string;
  name: string;
  task: string | null;
  face: AgentFace;
  tip: Point;
  color: CSSProperties;
  open: boolean;
  avoid?: DOMRect | null;
  /** Where the person dragged it: it sits there, kept in the window. */
  pinned?: ChatAt | null;
  /** Shrunk to its header strip: face, name, the latest line and an unread dot. */
  minimized?: boolean;
  stripLine?: string | null;
  /** Collapsed: the agent's latest line, beside its cursor. */
  latestLine?: string | null;
  unread?: boolean;
  onMove?: (at: ChatAt) => void;
  onMinimize?: (minimized: boolean) => void;
  /** The person paused this agent's driving: the header offers Resume driving. */
  paused?: boolean;
  onPause?: () => void;
  onResume?: () => void;
  /** Its cursor is elsewhere: the header offers Follow. */
  onFollow?: () => void;
  onOpen: () => void;
  onClose: () => void;
  onOpenChat: () => void;
  /** Opened, its composer takes focus (the person clicked to open it); off for a still render. */
  autoFocus?: boolean;
  /** The open chat: the chat tile's conversation and composer. */
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  // In the window's layer, never a tile's: below and right of the tip, kept whole in the window.
  // Measured once drawn: near the bottom it flips above the cursor, near the right edge it slides
  // left; opening it (taller, wider) measures it again.
  // Placed again only when where it goes changes, or when its own size does (a line arrives, the
  // reply box grows): never on every render, which measured it at each presence update. Never
  // while the person drags it either: the drag moves it, and it settles where it is let go.
  const avoidKey = avoid ? `${avoid.left},${avoid.top},${avoid.right},${avoid.bottom}` : "";
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const place = () => {
      if (el.dataset.dragging !== undefined) return;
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
  // Dragged by its header (or its strip): it follows the pointer by a transform alone, kept in the
  // window, and settles where it is let go. A press on a header button is that button's; a strip
  // pressed without a move restores the chat. A drag cut short by unmounting removes its
  // listeners too.
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);
  const drag = (e: React.PointerEvent<HTMLElement>) => {
    const el = box.current;
    if (!el || !onMove || e.button !== 0 || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const from = { x: e.clientX, y: e.clientY };
    const start = { left: parseFloat(el.style.left) || 0, top: parseFloat(el.style.top) || 0 };
    let to = start;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - from.x;
      const dy = ev.clientY - from.y;
      if (!moved && Math.hypot(dx, dy) < 3) return;
      moved = true;
      el.dataset.dragging = "";
      to = clampInWindow(el, start.left + dx, start.top + dy);
      el.style.transform = `translate(${to.left - start.left}px, ${to.top - start.top}px)`;
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      el.style.transform = "";
      delete el.dataset.dragging;
      endDrag.current = null;
    };
    const up = () => {
      stop();
      if (moved) {
        el.style.left = `${to.left}px`;
        el.style.top = `${to.top}px`;
        onMove(to);
      } else if (minimized) onMinimize?.(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    endDrag.current = stop;
  };
  // Opened by the person's click: the composer takes focus. Collapsed, nothing does.
  useEffect(() => {
    if (open && autoFocus)
      box.current?.querySelector<HTMLTextAreaElement>(".ibx-box textarea")?.focus();
  }, [open, autoFocus]);
  return (
    <div
      className="cs-cursor-chat"
      role={open ? "dialog" : "group"}
      aria-label={`Chat with ${name}`}
      data-cursor-chat={session}
      data-open={open ? "" : undefined}
      data-minimized={minimized ? "" : undefined}
      ref={box}
      style={{ ...color, left: tip.x + 14, top: tip.y + 36 }}
      // Collapsed, a click anywhere on it opens it; the box's own focus does too.
      onClick={open ? undefined : onOpen}
      onKeyDown={(e) => {
        // Esc collapses it, from its composer too (the draft is kept); while a turn runs, Esc in
        // the composer interrupts it instead and goes no further. An Esc a layer inside it already
        // took (a reaction popover closing, portaled but bubbling here) is that layer's alone; the
        // composer's own (it leaves the box) still collapses it, as the chat tile's does.
        if (e.key !== "Escape" || !open) return;
        if (e.defaultPrevented && !(e.target as HTMLElement).matches("input, textarea")) return;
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
            {role && <PresenceToggle role={role} name={name} className="ib" />}
            {(paused ? onResume : onPause) && (
              // The person's alone: the agent never pauses or resumes itself (C11).
              <span className="ib-icon" data-chat-pause={paused ? "resume" : "pause"}>
                <ChromeIconButton
                  icon={paused ? PointerPlay : PointerPause}
                  title={
                    paused
                      ? `Resume driving: ${name} uses your apps again`
                      : `Pause driving: stops ${name} using your apps; ${name} keeps working`
                  }
                  onClick={() => (paused ? onResume : onPause)?.()}
                />
              </span>
            )}
            <button
              type="button"
              className="ib"
              title="Open this chat in the right pane"
              onClick={onOpenChat}
            >
              Chat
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
      {open ? (
        <div className="ibx ibx-ov cs-cursor-chat-body" hidden={minimized}>
          {children}
        </div>
      ) : (
        <>
          {latestLine && (
            <div className="cs-cursor-chat-msgs" aria-live="polite">
              <div className="m ag">{latestLine}</div>
            </div>
          )}
          <div className="cs-cursor-chat-compose">
            <textarea
              rows={1}
              readOnly
              aria-label={`Message ${name}`}
              placeholder={`Message ${name}`}
              // Focusing the collapsed box opens the chat, docked where it is.
              onFocus={onOpen}
            />
          </div>
        </>
      )}
    </div>
  );
}
