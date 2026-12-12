// SPDX-License-Identifier: MIT
import { useCallback, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  beginSend,
  discardSend,
  markFailed,
  markStored,
  retrySend,
  seenSends,
  usePendingSends,
  type PendingSend,
} from "@/shared/lib/pending-sends";
import { useOrgStore } from "@/shared/stores/org-store";
import { workspaceReposForTeam } from "@/shared/lib/build-synthetic-repo";
import {
  unarchiveWorkspace,
  workspaceChatSend,
  type HumanMedia,
  type InboxTeam,
} from "@/tauri/commands";
import { exportTranscript, type ExportTranscriptOptions } from "../lib/export-transcript";
import type { WorkspaceChatHandle } from "./use-workspace-chat";

/** Shared actions for the room wherever the human opens it. */
export function useWorkspaceChatActions(
  workspaceId: string,
  displayName: string,
  teamKey: string,
  chat: WorkspaceChatHandle,
) {
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The person's text sends the log does not show yet: shown at once as pending rows, matched to
  // the stored message by the client id the send carries.
  const scope = `workspace-chat:${workspaceId}`;
  const seen = useMemo(
    () =>
      seenSends(
        chat.messages,
        (m) => m.messageId,
        (m) => m.clientId,
      ),
    [chat.messages],
  );
  const pending = usePendingSends(scope, seen);
  const deliver = useCallback(
    async (send: PendingSend) => {
      try {
        const result = await workspaceChatSend(workspaceId, send.text, {
          clientId: send.clientId,
        });
        markStored(scope, send.clientId, result.messageId);
      } catch (err) {
        markFailed(scope, send.clientId, err instanceof Error ? err.message : String(err));
      }
    },
    [workspaceId, scope],
  );
  /** Show `text` as a pending row and send it behind the composer: the box is free for the next
   *  message at once. A failure stays on its row, with its text and a Retry. */
  const submit = useCallback(
    (text: string) => {
      setSendError(null);
      beginSend(scope, text, deliver);
    },
    [deliver, scope],
  );
  const retry = useCallback((clientId: string) => retrySend(scope, clientId), [scope]);
  const dismiss = useCallback((clientId: string) => discardSend(scope, clientId), [scope]);

  /** Post `text`, with one GIF sent under `team`, the team its search used (the room's team,
   *  never the viewer's active one), or staged images by their `imageTokens`, in order, also
   *  under `team`. */
  const send = useCallback(
    async (text: string, media?: HumanMedia, team?: InboxTeam, imageTokens?: string[]) => {
      setSendError(null);
      setSending(true);
      try {
        await workspaceChatSend(
          workspaceId,
          text,
          imageTokens?.length ? { imageTokens, team } : media ? { media, team } : undefined,
        );
        // The engine's own `codesense:workspace-chat-updated` event will nudge the hook to
        // re-read and render the message. A picture send has no pending row; its draft stays
        // staged.
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        setSendError(message);
        throw err;
      } finally {
        setSending(false);
      }
    },
    [workspaceId],
  );

  const unarchive = useCallback(async () => {
    try {
      await unarchiveWorkspace(workspaceId);
      // Store mirror picks up the change via `codesense:workspace-archive-changed`.
    } catch (err) {
      toast(`Couldn't unarchive: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [workspaceId]);

  const workspaceRepos = useOrgStore((s) => s.workspaceRepos);
  const teamContentPath = useMemo(
    () => workspaceReposForTeam(workspaceRepos, teamKey)[0]?.teamContentPath ?? "",
    [workspaceRepos, teamKey],
  );

  const exportFn = useCallback(async () => {
    if (!chat.messages) return;
    if (!teamContentPath) {
      toast("Can't export: no team content path is active.");
      return;
    }
    const options: ExportTranscriptOptions = {
      workspaceId,
      displayName,
      teamContentPath,
      messages: chat.messages,
    };
    try {
      const path = await exportTranscript(options);
      toast(`Exported transcript to ${path}`);
    } catch (err) {
      toast(`Couldn't export: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [chat.messages, displayName, teamContentPath, workspaceId]);

  return {
    sendError,
    sending,
    send,
    pending,
    submit,
    retry,
    dismiss,
    unarchive,
    exportFn,
    dismissError: () => setSendError(null),
  };
}
