// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { WifiOff } from "lucide-react";

import { goToSession } from "@/features/inbox/actions";
import { revealSlot } from "@/features/shell/slots/reveal-slot";
import { InboxViewProvider, type InboxView } from "@/features/inbox/components/inbox-view-context";
import { InboxLoading, ReadFailure, StaleNotice } from "@/features/inbox/components/primitives";
import { Conversation } from "@/features/inbox/components/threads-lens";
import { useAgentConversation } from "@/features/inbox/hooks/use-agent-conversation";
import { useDeliveryMarks } from "@/features/inbox/hooks/use-delivery-marks";
import { useDocumentVisible } from "@/features/inbox/hooks/use-document-visible";
import { useSessionInbox } from "@/features/inbox/hooks/use-session-inbox";
import { HUMAN, msgKey, participant, sendCheck } from "@/features/inbox/model";
import { UNKNOWN_MACHINE_LABEL } from "@/features/machines/lib/machine-offline";
import {
  AgentAsk,
  AgentHeadFace,
  AgentHeadStatus,
  PopupViewSwitch,
  usePopupViewKey,
  type AgentViewProps,
} from "@/features/viewer/components/agents-popup-head";
import { AGENT_POPUP_SIZE } from "@/features/viewer/components/agents-popover";
import { QuickViewFrame, type RowPopupSize } from "@/features/viewer/components/quick-view-frame";
import { useHostedPeek, type QuickViewAgent } from "@/features/viewer/lib/quick-view-store";
import { markInboxMessageRead } from "@/tauri/commands";

export interface InboxChatProps {
  /** The agent as the quick view's target: its team and handle. */
  agent: QuickViewAgent;
  /** The agent's name, for the header. */
  name: string;
  /** The status word the row shows. */
  statusWord: string;
  /** The workspace the agent works in, when it has one. */
  workspace: string | null;
  /** The question the agent is waiting on, shown above the header. */
  ask?: string | null;
  /** The agent's inbox address. */
  handle: string;
  /** The team a first message goes to when no earlier message names one. */
  teamKey: string;
  /** The machine it runs on, when that machine is offline: mail waits for it. */
  offlineMachine: string | null;
  /** The row it was opened from: the popup sits beside it, its arrow pointing at it. */
  anchor: HTMLElement;
  /** Just switched here from its other view (Chat | CLI): it shows in place, no entrance. */
  switched?: boolean;
  /** Close it. `restoreFocus` is true for Escape, ⌘W and the close button. */
  onClose: (restoreFocus: boolean) => void;
  /** Show the agent's CLI tab with its inbox open; null when it has no tab to show. */
  onOpenInCli: (() => void) | null;
  /** The popover's Chat | CLI switch (this is its chat); absent, the popup shows no switch. */
  view?: AgentViewProps["view"];
  /** What sits under the header: the facts line and the agent's question. */
  details?: ReactNode;
}

/** The agent popup's one size (its CLI's too, so a switch never jumps), with the chat's chrome:
 *  its header, gaps and padding before they are measured. */
const CHAT_SIZE: RowPopupSize = { ...AGENT_POPUP_SIZE, chromePx: 80 };

/** Escape in a composer holding a draft leaves the box (the draft stays); a second one closes. */
const draftFocused = (dialog: HTMLElement) => {
  const active = document.activeElement;
  return (
    active instanceof HTMLTextAreaElement &&
    dialog.contains(active) &&
    active.value.trim().length > 0
  );
};

/** The note an agent on an offline machine wears: its mail is kept on this Mac and pushed to it
 *  again when the machine reconnects. `machine` is its name, or {@link UNKNOWN_MACHINE_LABEL}. */
function offlineNote(machine: string): string {
  const named = machine === UNKNOWN_MACHINE_LABEL ? "A remote machine" : machine;
  return `${named} is offline. Messages are delivered when it reconnects.`;
}

/**
 * The inbox chat: an agent's conversation with you, opened from its row without switching the
 * CLI tab, in the quick view's frame. It reads the same session inbox the tab's inbox rail
 * reads and sends through the same composer, so a message here is the message the rail shows.
 * Opening it reads what the agent sent you, as the rail's conversation does.
 */
export function InboxChatPopover({
  agent,
  name,
  statusWord,
  workspace,
  ask,
  handle,
  teamKey,
  offlineMachine,
  anchor,
  switched = false,
  onClose,
  onOpenInCli,
  view: popoverView,
  details,
}: InboxChatProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null);
  // The one thing the quick view shows while open; a file peek or another agent's replaces it.
  useHostedPeek(agent, () => onClose(false));
  usePopupViewKey(dialogRef, popoverView);
  const read = useSessionInbox(handle);
  // Only this agent's inbox: a read still naming the agent shown before is not shown for it.
  const data = read.data && read.data.handle === handle ? read.data : null;
  const { source, error, reload } = read;
  // The agent the chat shows: a handle names a session within its team, so the team is part of
  // it. Joined as JSON: a team name or a handle can hold any separator a plain join would use.
  const chatKey = JSON.stringify([teamKey, handle]);
  const { team, home, teamMessages, conversation, dir, roles } = useAgentConversation({
    data,
    source,
    handle,
    teamKey,
    chatKey,
  });
  // Queued or Delivered on what you send here; what the chat opens on is history.
  const marks = useDeliveryMarks({
    chatKey,
    handle,
    team,
    home,
    conversation,
    loaded: data !== null,
  });
  // Where the New line goes: the first message it sent you that was unread as the chat opened.
  // Kept while the chat shows this agent, though opening it reads them.
  const [newLine, setNewLine] = useState<{ chat: string; from: string | null } | null>(null);
  const newFrom = newLine?.chat === chatKey ? newLine.from : undefined;
  if (newFrom === undefined && data) {
    const first = conversation.find((m) => m.from === handle && m.unread);
    setNewLine({ chat: chatKey, from: first ? msgKey(first) : null });
  }

  // On screen, the chat reads what the agent sent you; nothing else is marked.
  const windowShown = useDocumentVisible();
  const marked = useRef(new Set<string>());
  useEffect(() => {
    if (source !== "live" || !windowShown) return;
    for (const m of conversation) {
      const k = msgKey(m);
      if (m.from !== handle || !m.unread || marked.current.has(k)) continue;
      marked.current.add(k);
      void markInboxMessageRead(m.team, m.id).catch(() => marked.current.delete(k));
    }
  }, [source, windowShown, conversation, handle]);

  // Focus starts on the popup, then moves into the composer once the conversation has loaded
  // (unless the user has already moved it elsewhere).
  // A first read that failed hands it to Try again instead, the one thing to do then.
  const loaded = data !== null;
  const failedRead = !loaded && !!error;
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true });
  }, [dialogRef]);
  useEffect(() => {
    if (!loaded && !failedRead) return;
    const dialog = dialogRef.current;
    const target = loaded
      ? dialog?.querySelector<HTMLElement>(".ibx-comp textarea")
      : dialog?.querySelector<HTMLElement>("[data-testid='ibx-read-retry']");
    const active = document.activeElement;
    if (target && (active === dialog || active === document.body)) {
      target.focus({ preventScroll: true });
    }
  }, [loaded, failedRead, dialogRef]);

  const closeRef = useRef(onClose);
  useLayoutEffect(() => {
    closeRef.current = onClose;
  });
  const view: InboxView = useMemo(
    () => ({
      me: HUMAN,
      targets: [handle],
      dir,
      // The shown team's mail, and that team to fall back on: a send goes to the team the chat
      // shows, never to another team the agent last wrote in.
      messages: teamMessages,
      roles,
      held: [],
      // Its own drafts: closing the chat and opening it again finds what was being written.
      drafts: `agent-chat:${chatKey}`,
      fallbackTeam: team ?? home,
      source,
      // The chat draws no Reply chips: everything here goes to this agent.
      replyTo: () => {},
      goTo: (key) => void goToSession(key),
      // An ended agent's mail goes to its role: the chat hands over to that role's inbox, in
      // this agent's team (another team's same-named role is another queue). The chat closes
      // first, handing focus back to its row; the rollup opens on the next frame, so it records
      // that row, not the chat's button that is gone, as where to return focus when it closes.
      // With no team to name there is none to open (every team's queue of that name is not this
      // one), so the chat offers none.
      openRoleInbox: team
        ? (roleKey) => {
            closeRef.current(true);
            requestAnimationFrame(() =>
              revealSlot("right-pane", {
                surface: "inbox",
                presentation: "overlay",
                intent: { conversation: roleKey, ...team, focusComposer: true },
              }),
            );
          }
        : undefined,
      // The header says the machine is offline; the composer's line need not say it again.
      offlineNoted: offlineMachine !== null,
    }),
    [handle, chatKey, dir, teamMessages, roles, home, team, source, offlineMachine],
  );

  // What a first message does, as the agent stands: it waits for an offline machine, and an
  // ended agent's goes to the role it held.
  const check = sendCheck(handle, dir, teamMessages);
  const emptyNote = offlineMachine
    ? `What you send waits for ${offlineMachine} to reconnect.`
    : check.kind === "ended"
      ? check.role
        ? `${name} has ended, so it won't read new messages; what you have to say goes to #${check.role}.`
        : `${name} has ended, so it won't read new messages.`
      : participant(dir, handle).state === "idle"
        ? `What you send lands in ${name}'s inbox, and it wakes to read it.`
        : `What you send lands in ${name}'s inbox.`;

  return (
    <QuickViewFrame
      frameRef={dialogRef}
      anchor={anchor}
      size={CHAT_SIZE}
      // The agent's own overlay surface and entrance, as its row popover had.
      className="ag-quick-send"
      name={name}
      label={`Messages with ${name}`}
      testId="agent-inbox-chat"
      frameAttrs={{ "data-switched": switched ? "" : undefined }}
      icon={<AgentHeadFace name={name} />}
      detail={<AgentHeadStatus statusWord={statusWord} workspace={workspace} />}
      banner={<AgentAsk name={name} ask={ask} />}
      actions={
        popoverView && <PopupViewSwitch shown={popoverView.shown} onChange={popoverView.onChange} />
      }
      // Only an agent with a tab to go to has the way there.
      primary={onOpenInCli ? "Go to tile" : undefined}
      onPrimary={onOpenInCli ?? undefined}
      onClose={onClose}
      // Esc in a composer holding a draft leaves the box (the draft stays); a second one closes.
      keepEscape={draftFocused}
      // The facts line and an offline note sit under the header; the conversation takes the size.
      subhead={
        <>
          {details}
          {offlineMachine && (
            <div className="ag-chat-note" role="status">
              <WifiOff className="size-3" aria-hidden />
              <span>{offlineNote(offlineMachine)}</span>
            </div>
          )}
        </>
      }
    >
      <div className="ibx ag-chat-body ag-chat-body-framed h-full">
        <InboxViewProvider value={view}>
          {error && data && <StaleNotice error={error} onRetry={() => void reload()} />}
          {error && !data ? (
            <ReadFailure what={`${name}'s inbox`} error={error} onRetry={() => void reload()} />
          ) : !data ? (
            <InboxLoading what={`${name}'s inbox`} />
          ) : (
            <Conversation
              thread={{ key: handle, messages: conversation }}
              request={null}
              defaultTo={handle}
              quick
              marks={marks}
              newFrom={newFrom ?? null}
              empty={
                <div className="ibx-empty" data-testid="agent-inbox-chat-empty">
                  <strong>No messages yet</strong>
                  {emptyNote}
                </div>
              }
            />
          )}
        </InboxViewProvider>
      </div>
    </QuickViewFrame>
  );
}
