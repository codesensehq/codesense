// SPDX-License-Identifier: MIT
import { beginSend, markFailed, markStored } from "@/shared/lib/pending-sends";
import type { InboxTeam } from "@/tauri/commands";

import type { ConversationMessage } from "./api";
import { sendFromInbox } from "./actions";
import { chatPendingScope } from "./model";

/**
 * Sends `text` to an agent as a pending row of its chat thread `threadKey`: the row shows at once
 * wherever that thread is shown (its terminal tab's chat, the bubble beside its cursor), and is
 * matched to the stored message by its id once the engine keeps it. A failure stays on the row
 * with its reason, and a Retry sends it again under its id. The thread key is the one
 * `useAgentChat` gives every surface.
 */
export function sendAgentChat(opts: {
  threadKey: string;
  to: string;
  text: string;
  messages: readonly ConversationMessage[];
  fallbackTeam: InboxTeam | null;
  team?: InboxTeam | null;
  inReplyTo?: ConversationMessage | null;
  /** Told the stored message's id once the engine has it (the cursor's chat marks it). */
  onStored?: (id: number) => void;
}): void {
  const { threadKey, text, onStored, ...route } = opts;
  const scope = chatPendingScope(threadKey);
  beginSend(scope, text, async (pending) => {
    let reported = false;
    const ok = await sendFromInbox({
      ...route,
      text: pending.text,
      clientId: pending.clientId,
      onStored: (id) => {
        markStored(scope, pending.clientId, id);
        onStored?.(id);
      },
      onFailed: (reason, canRetry) => {
        reported = true;
        markFailed(scope, pending.clientId, reason, canRetry !== false);
      },
    });
    if (!ok && !reported) markFailed(scope, pending.clientId, "it did not go out");
  });
}
