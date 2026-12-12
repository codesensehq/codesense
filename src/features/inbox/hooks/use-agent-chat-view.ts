// SPDX-License-Identifier: MIT
/**
 * The world an agent's chat is drawn in: the `InboxView` its `Conversation` and composer read, and
 * the Queued/Delivered marks of what the person sent. The chat tile's overlay and the chat at the
 * agent's cursor both build it here, so the one thread reads, renders and sends the same in both.
 */
import { useMemo } from "react";

import type { InboxTeam } from "@/tauri/commands";

import { goToSession } from "../actions";
import { HUMAN, type Directory } from "../model";
import type { InboxView } from "../components/inbox-view-context";
import type { useAgentChat } from "./use-agent-chat";
import { useDeliveryMarks } from "./use-delivery-marks";

export function useAgentChatView(
  chat: ReturnType<typeof useAgentChat>,
  {
    dir = chat.dir,
    drafts,
    onStored,
  }: {
    /** The roster names, when the surface renames someone (a CLI started by hand). */
    dir?: Directory;
    /** Where unsent drafts are kept (see `InboxView.drafts`). */
    drafts: string;
    /** Told each sent message's team and id once stored. */
    onStored?: (team: InboxTeam, id: number) => void;
  },
) {
  const { handle, teamMessages, roles, team, home, source } = chat;
  const view: InboxView = useMemo(
    () => ({
      me: HUMAN,
      targets: [handle],
      dir,
      messages: teamMessages,
      roles,
      held: [],
      drafts,
      fallbackTeam: team ?? home,
      source,
      // Everything here goes to this agent: no Reply chips to aim elsewhere.
      replyTo: () => {},
      goTo: (key) => void goToSession(key),
      onStored,
    }),
    [handle, dir, teamMessages, roles, drafts, team, home, source, onStored],
  );
  // What the chat opens on is history: marks read the thread only once it has loaded.
  const marks = useDeliveryMarks({
    chatKey: chat.chatKey,
    handle: handle || null,
    team,
    home,
    conversation: chat.conversation,
    loaded: chat.data !== null,
  });
  return { view, marks };
}
