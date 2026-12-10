// SPDX-License-Identifier: MIT
import {
  ChatCliFlip,
  ChatCliSwitch,
  type ChatCliMode,
} from "@/features/inbox/components/chat-cli-switch";
import { useTabInboxCounts } from "@/features/inbox/hooks/use-tab-inbox-unread";
import { useCliNeedsYou } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { cliLabel } from "@/features/viewer/lib/hand-agents";
import { useTabAgentCli } from "@/features/viewer/stores/agent-inbox-rail-store";
import { useHeldLines } from "@/features/viewer/stores/held-output-store";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";

/**
 * A terminal tab's Chat | CLI switch over its session: unread mail on Chat, the lines its CLI
 * held and what the CLI needs on CLI, and ⌘I as the key. Nothing renders while no agent CLI runs
 * in the session, unless the tab is an agent's (`agent`). A strip tab's caption labels it by its
 * width; a tile's tab bar shows one icon, the view the tab is not showing (`single`), and takes
 * the CLI's asks from the needs-you set (`inputNeeded`).
 */
export function SessionChatCliSwitch({
  tabId,
  sessionId,
  mode,
  onChange,
  width = 0,
  iconOnly = false,
  disabledReason = null,
  inputNeeded,
  agent = false,
  directOnly = false,
  single = false,
}: {
  tabId: string;
  sessionId: string;
  mode: ChatCliMode;
  onChange: (next: ChatCliMode, how: "pointer" | "keyboard") => void;
  width?: number;
  iconOnly?: boolean;
  disabledReason?: string | null;
  /** A tile's: whether the needs-you set holds an ask its CLI answers. */
  inputNeeded?: boolean;
  /** The tab is an agent's: the switch stays once its CLI has ended, for the chat's history. */
  agent?: boolean;
  /** A tile's: Chat counts the mail to the agent alone; its workspace's room is counted on the
   *  workspace header's Party button. */
  directOnly?: boolean;
  /** A tile bar's: one icon, the other view's, in the same place in both views. */
  single?: boolean;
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
  const shortcut = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-agent-inbox"));
  if (!running && !agent) return null;
  const unread = directOnly ? counts.direct : counts.direct + counts.group;
  const unreadDetail = directOnly
    ? `${counts.direct} messages`
    : `${counts.direct} messages · ${counts.group} in group chat`;
  if (single)
    return (
      <ChatCliFlip
        tabId={tabId}
        mode={mode}
        onChange={onChange}
        disabledReason={disabledReason}
        unread={unread}
        unreadDetail={unreadDetail}
        heldLines={heldLines}
        needs={needs}
        shortcut={shortcut}
        pendingCover={pendingCover && cliLabel(pendingCover)}
      />
    );
  return (
    <ChatCliSwitch
      tabId={tabId}
      mode={mode}
      onChange={onChange}
      width={width}
      iconOnly={iconOnly}
      disabledReason={disabledReason}
      unread={unread}
      unreadDetail={unreadDetail}
      heldLines={heldLines}
      needs={needs}
      shortcut={shortcut}
      // The pending ring names the CLI before the roster lists it.
      pendingCover={pendingCover && cliLabel(pendingCover)}
    />
  );
}
