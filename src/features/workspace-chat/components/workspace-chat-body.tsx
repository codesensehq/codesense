// SPDX-License-Identifier: MIT
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { PendingSend } from "@/shared/lib/pending-sends";
import type { WorkspaceChatMessage } from "@/tauri/commands";

import { faceKey, type AgentFace } from "@/features/viewer/lib/agent-list-view";

import { useChatFaceSize } from "../lib/chat-face-size";
import type { ChatDensity } from "../lib/chat-density";
import { colourForHandle, initialForHandle } from "../lib/role-colour";

import { WorkspaceChatMessageRow } from "./workspace-chat-message-row";
import { WorkspaceChatSystemRow } from "./workspace-chat-system-row";
import { WorkspaceChatSystemFold } from "./workspace-chat-system-fold";
import { foldSystemRuns } from "../lib/fold-system-rows";

export interface ChatIdentity {
  name: string;
  color: string;
  initials: string;
  /** The sender's face; without one, the row draws its initials as a mark. */
  face?: AgentFace;
  /** The role the sender holds, shown as a coloured label by its name. */
  role?: string;
  tag?: string;
  machine?: string;
}
export interface WorkspaceChatBodyProps {
  emptyState?: React.ReactNode;
  unreadAfter?: number;
  unreadExclude?: string;
  unreadLabel?: string;
  identify?: (from: string, fromName: string) => ChatIdentity;
  messages: WorkspaceChatMessage[] | null;
  loading: boolean;
  error: string | null;
  density: ChatDensity;
  /** HUMAN sentinel override — defaults to `"human"`. Tests inject a stub. */
  humanSentinel?: string;
  /** Something else takes the log's place (a pin opened on a short pane). The log stays
   *  mounted, and when it shows again it is back at its newest message if it was following. */
  hidden?: boolean;
  /** The person's sends the log does not show yet, drawn after its messages, muted; a failed
   *  one says so, with Retry. They are the person's own, so they take `humanSentinel`. */
  pending?: readonly PendingSend[];
  /** The name a pending send shows under. */
  pendingName?: string;
  onRetry?: (clientId: string) => void;
  onDismiss?: (clientId: string) => void;
}

const NO_PENDING: readonly PendingSend[] = [];

/** Whether each message starts a run: a new sender, or after a system row. */
function leadFlags(messages: readonly WorkspaceChatMessage[]): boolean[] {
  let lastFrom: string | null = null;
  let lastKind: WorkspaceChatMessage["kind"] | null = null;
  return messages.map((msg) => {
    const isSystem = msg.kind === "system";
    const lead = isSystem || msg.from !== lastFrom || lastKind !== "chat";
    lastFrom = isSystem ? null : msg.from;
    lastKind = msg.kind;
    return lead;
  });
}

/** A row's key: the id a send named it by when it has one, so a pending row and the stored
 *  message it becomes are one row. */
const rowKey = (msg: { clientId?: string | null; messageId: number }) =>
  msg.clientId ? `c:${msg.clientId}` : `m:${msg.messageId}`;

/** What a pending send draws: a chat message of the person's own, not stored yet. */
function pendingMessage(
  p: PendingSend,
  workspaceId: string,
  from: string,
  fromName: string,
): WorkspaceChatMessage {
  return {
    messageId: 0,
    clientId: p.clientId,
    from,
    fromName,
    createdAtMs: p.createdAtMs,
    text: p.text,
    workspaceId,
    kind: "chat",
  };
}

/** `identify`, with each sender's identity kept while it stays the same, so a row that did not
 *  change gets the same `identity` object and does not render again. */
function useStableIdentify(identify: WorkspaceChatBodyProps["identify"]) {
  const [kept] = useState(() => new Map<string, ChatIdentity>());
  return (from: string, fromName: string): ChatIdentity | undefined => {
    const next = identify?.(from, fromName);
    if (!next) return undefined;
    const key = `${from}\u0000${fromName}`;
    const prev = kept.get(key);
    if (
      prev &&
      prev.name === next.name &&
      prev.color === next.color &&
      prev.initials === next.initials &&
      prev.role === next.role &&
      (prev.face ? faceKey(prev.face) : null) === (next.face ? faceKey(next.face) : null) &&
      prev.tag === next.tag &&
      prev.machine === next.machine
    )
      return prev;
    kept.set(key, next);
    return next;
  };
}

/**
 * SW-WC-3 — the chat pane's scrollable body.
 *
 * Renders the message list via `<WorkspaceChatMessageRow>` (which delegates
 * body rendering to `<InboxMessageContent>` per the engine design §3.5
 * MANDATORY reuse directive). System rows render through
 * `<WorkspaceChatSystemRow>`. Follow-up detection (consecutive sender)
 * drives the density-specific collapse.
 */
export function WorkspaceChatBody({
  messages,
  loading,
  error,
  density,
  humanSentinel = "human",
  emptyState,
  unreadAfter,
  unreadExclude,
  unreadLabel,
  identify,
  hidden = false,
  pending = NO_PENDING,
  pendingName = "you",
  onRetry,
  onDismiss,
}: WorkspaceChatBodyProps): React.JSX.Element {
  const identityOf = useStableIdentify(identify);
  // The rows drawn: the log's messages, then the sends it does not show yet.
  const shown = useMemo(() => {
    const room = messages?.at(-1)?.workspaceId ?? "";
    return [
      ...(messages ?? []),
      ...pending.map((p) => pendingMessage(p, room, humanSentinel, pendingName)),
    ];
  }, [messages, pending, humanSentinel, pendingName]);
  const leads = useMemo(() => leadFlags(shown), [shown]);
  const pendingById = useMemo(() => new Map(pending.map((p) => [p.clientId, p])), [pending]);
  // The first stored message past `unreadAfter` that is not the excluded sender's.
  const firstUnreadId = useMemo(() => {
    if (unreadAfter === undefined) return null;
    const first = (messages ?? []).find(
      (m) => m.kind === "chat" && m.from !== unreadExclude && m.messageId > unreadAfter,
    );
    return first?.messageId ?? null;
  }, [messages, unreadAfter, unreadExclude]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
  const faceSize = useChatFaceSize(bodyEl);
  // Was the FIRST paint for this message set still pending? The near-bottom
  // threshold below is right for incremental appends but wrong for the first
  // paint of a long log, where scrollTop = 0 but we must land on the newest
  // message. This flag flips false after the first non-null `messages` seen
  // (review #2 fix).
  const firstPaintRef = useRef(true);

  // Auto-scroll to the tail: unconditional on the first paint after messages
  // populate (otherwise a long log lands on the oldest row); on subsequent
  // updates only when the user is already near the bottom (don't yank them
  // mid-read).
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el || messages === null) return;
    if (firstPaintRef.current) {
      firstPaintRef.current = false;
      el.scrollTop = el.scrollHeight;
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceFromBottom < 120) {
      el.scrollTop = el.scrollHeight;
    }
  }, [shown, messages]);

  // Hidden, the log can lose its place: shown again, it goes back to the tail if its reader was
  // following, and does not send one who had scrolled up there. Where the reader is comes from
  // the log's scrolls while it is shown (hidden, it measures as scrolled to nothing).
  const hiddenBefore = useRef(hidden);
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el && !hidden && hiddenBefore.current && following.current) el.scrollTop = el.scrollHeight;
    hiddenBefore.current = hidden;
  }, [hidden]);

  // A workspace swap (`messages` back to null) resets the first-paint latch so
  // the NEXT populate re-anchors to the tail.
  useLayoutEffect(() => {
    if (messages === null) firstPaintRef.current = true;
  }, [messages]);

  if (loading && messages === null) {
    return (
      <div className="wc-status" data-testid="workspace-chat-loading" role="status">
        Loading chat…
      </div>
    );
  }

  if (error && messages === null) {
    const isNoEngine = /workspace chat engine not installed/i.test(error);
    return (
      <div className="wc-status" data-testid="workspace-chat-no-engine" role="status">
        <strong>Chat isn't available</strong>
        {isNoEngine ? "The workspace chat engine isn't installed in this build." : error}
      </div>
    );
  }

  if ((!messages || messages.length === 0) && pending.length === 0 && !emptyState) {
    return (
      <div className="wc-status" data-testid="workspace-chat-empty-conv" role="status">
        <strong>No messages yet</strong>
        Post the first message to start the thread.
      </div>
    );
  }

  return (
    <div
      className="wc-body"
      ref={(el) => {
        bodyRef.current = el;
        setBodyEl(el);
      }}
      tabIndex={0}
      role="log"
      aria-live="polite"
      aria-label="Workspace chat messages"
      data-testid="workspace-chat-body"
      onScroll={(e) => {
        // Only a shown log says where its reader is; hidden, it reads as scrolled to nothing.
        if (hidden) return;
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
      }}
    >
      {foldSystemRuns(shown).map((item) => {
        if (item.kind === "fold") {
          return (
            <WorkspaceChatSystemFold
              key={`fold-${item.rows[0].messageId}`}
              rows={item.rows}
              summary={item.summary}
              density={density}
            />
          );
        }
        const { message: msg, index: i } = item;
        if (msg.kind === "system") {
          return (
            <WorkspaceChatSystemRow
              key={`sys-${msg.messageId}`}
              text={msg.text}
              createdAtMs={msg.createdAtMs}
              density={density}
            />
          );
        }
        const send =
          msg.messageId === 0 && msg.clientId ? pendingById.get(msg.clientId) : undefined;
        const isHuman = msg.from === humanSentinel;
        const firstUnread = !send && firstUnreadId === msg.messageId;
        return (
          <Fragment key={rowKey(msg)}>
            {firstUnread && unreadLabel && (
              <div className="ibx-new" role="separator">
                {unreadLabel}
              </div>
            )}
            <WorkspaceChatMessageRow
              identity={identityOf(msg.from, msg.fromName)}
              message={msg}
              isLead={leads[i] || firstUnread}
              isHuman={isHuman}
              avatarGlyph={initialForHandle(msg.from, msg.fromName)}
              roleColour={colourForHandle(msg.from)}
              faceSize={faceSize}
              send={send}
              onRetry={onRetry}
              onDismiss={onDismiss}
            />
          </Fragment>
        );
      })}
      {!shown.some((m) => m.kind === "chat") && emptyState}
    </div>
  );
}
