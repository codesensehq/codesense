// SPDX-License-Identifier: MIT
import { useState } from "react";

import type { InboxTeam } from "@/tauri/commands";

import type { ConversationMessage } from "../api";
import { sameTeam } from "../model";
import { createDeliveryTracker, type DeliveryMark } from "../lib/delivery-marks";
import { useInboxSessionOf } from "./use-inbox-sessions";
import { useMessageDelivery } from "./use-message-delivery";

/**
 * Queued or Delivered on what the person sends to one agent in a chat, by the kit's rule: each
 * message's own messageDelivery row where the host pushes it, else the lead's sessions() row.
 * One tracker lives as long as `chatKey`. What the chat opens on is history, so it reads the
 * thread only once `loaded`. With no `handle` (a role queue, the human) there is no lead to
 * wait on and no mark.
 */
export function useDeliveryMarks({
  chatKey,
  handle,
  team,
  home = null,
  conversation,
  loaded,
}: {
  chatKey: string;
  handle: string | null;
  /** The team the chat's messages are in, when known. */
  team: InboxTeam | null;
  /** The team whose delivery rows to read when `team` is not known yet. */
  home?: InboxTeam | null;
  conversation: readonly ConversationMessage[];
  loaded: boolean;
}): (m: ConversationMessage) => DeliveryMark | null {
  // Its own session's row and counts only: another agent's unread redraws no chat.
  const lead = useInboxSessionOf(handle);
  const delivery = useMessageDelivery(team ?? home);
  const [tracked, setTracked] = useState({ chatKey, tracker: createDeliveryTracker() });
  if (tracked.chatKey !== chatKey) setTracked({ chatKey, tracker: createDeliveryTracker() });
  const tracker = tracked.tracker;
  if (loaded && handle) tracker.observe(conversation, handle, lead);
  return (m) =>
    handle
      ? tracker.markOf(
          m,
          lead,
          !team || sameTeam(m.team, team) ? (delivery.get(m.id) ?? null) : null,
        )
      : null;
}
