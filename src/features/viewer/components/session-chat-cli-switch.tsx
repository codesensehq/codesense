// SPDX-License-Identifier: MIT
import { ChatCliSwitch, type ChatCliMode } from "@/features/inbox/components/chat-cli-switch";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { useTabInboxCounts } from "@/features/inbox/hooks/use-tab-inbox-unread";
import { useCliNeedsYou } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { cliLabel } from "@/features/viewer/lib/hand-agents";
import { useRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import { useTabAgentCli } from "@/features/viewer/stores/agent-inbox-rail-store";
import { useHeldLines } from "@/features/viewer/stores/held-output-store";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

/**
 * A terminal tab's Chat | CLI switch over its session: unread mail on Chat, the lines its CLI
 * held and what the CLI needs on CLI, and ⌘I as the key. Nothing renders while no agent CLI runs
 * in the session, unless the tab is an agent's (`agent`). A strip tab's caption labels it by its
 * width; a tile's tab bar shows icons only and takes the CLI's asks from the needs-you set
 * (`inputNeeded`).
 */
export function SessionChatCliSwitch({
  tabId,
  sessionId,
  mode,
  onChange,
  width = 0,
  iconOnly = false,
  disabledReason = null,
  party = false,
  inputNeeded,
  agent = false,
}: {
  tabId: string;
  sessionId: string;
  mode: ChatCliMode;
  onChange: (next: ChatCliMode, how: "pointer" | "keyboard") => void;
  width?: number;
  iconOnly?: boolean;
  disabledReason?: string | null;
  /** Count the person's unread in the Party chat apart, on its own badge (a tile's switch).
   *  Only a session in a workspace's chat has one. */
  party?: boolean;
  /** A tile's: whether the needs-you set holds an ask its CLI answers. */
  inputNeeded?: boolean;
  /** The tab is an agent's: the switch stays once its CLI has ended, for the chat's history. */
  agent?: boolean;
}) {
  const viewerNeeds = useCliNeedsYou(sessionId);
  // The set leaves a startup screen out on purpose: that one is still the host's session row's,
  // which is what the viewer reads it from.
  const needs =
    inputNeeded === undefined
      ? viewerNeeds
      : inputNeeded
        ? "permission"
        : viewerNeeds === "startup"
          ? viewerNeeds
          : null;
  const { running, pendingCover } = useTabAgentCli(sessionId);
  const counts = useTabInboxCounts(sessionId);
  const heldLines = useHeldLines(sessionId);
  const workspaceId = useInboxSessionsStore(
    (s) => s.sessions?.find((r) => r.sessionId === sessionId)?.chatWorkspaceId || null,
  );
  const apart = party && workspaceId !== null;
  // The room's count is the person's, the same on every tab of its workspace.
  const roomUnread = useRoomUnreadForYou(apart ? workspaceId : null);
  const shortcut = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-agent-inbox"));
  if (!running && !agent) return null;
  return (
    <ChatCliSwitch
      tabId={tabId}
      mode={mode}
      onChange={onChange}
      width={width}
      iconOnly={iconOnly}
      disabledReason={disabledReason}
      unread={apart ? counts.direct : counts.direct + counts.group}
      unreadDetail={apart ? undefined : `${counts.direct} messages · ${counts.group} in group chat`}
      party={apart ? roomUnread : undefined}
      heldLines={heldLines}
      needs={needs}
      shortcut={shortcut}
      // The pending ring names the CLI before the roster lists it.
      pendingCover={pendingCover && cliLabel(pendingCover)}
    />
  );
}
