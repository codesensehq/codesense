// SPDX-License-Identifier: MIT
/**
 * One agent's chat thread, the same wherever it is shown: its terminal tab's chat and the bubble
 * beside its cursor read and send the one thread, keyed by its session (its role's first
 * session across handoffs) and by message ids. Both read the inbox the engine keeps, re-read on
 * the same change events, and share pending sends by `threadKey`
 * (`sendAgentChat`), so a message sent in either shows in both under one id.
 */
import { useMemo, useState } from "react";

import { isForemanAgent } from "@/features/foreman/open-foreman";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useHandStartedCli } from "@/features/viewer/hooks/use-hand-started-cli";
import { useEqualSelector } from "@/shared/hooks/use-equal-selector";
import { structurallyEqual } from "@/shared/lib/structural-equal";

import { threadOf } from "../lib/chat-core";
import type { RoleSession } from "../lib/role-chat";
import { useAgentConversation } from "./use-agent-conversation";
import { useInboxSessionOf } from "./use-inbox-sessions";
import { useAgentInbox } from "./use-session-inbox";

const NO_ROLE_SESSIONS: readonly RoleSession[] = [];

/** `sessionId`'s chat thread in `teamKey`: what to show and where a message goes. `threadKey`
 *  names the thread for pending sends in every surface. */
export function useAgentChat(sessionId: string, teamKey: string) {
  // This session's own row only: in a tile, another agent's roster change redraws no chat.
  const row = useAgentListProjectionStore(
    useEqualSelector(
      (s) => s.sessions?.find((r) => r.sessionId === sessionId) ?? null,
      structurallyEqual,
    ),
  );
  // The thread is the saved agent and story the session was launched with, keyed by the one
  // thread rule the engine keys it by (its pins and its mail): the launch's agent, else the one
  // its tab says it runs. It is known before any mail is read, so a successor opens on its
  // predecessor's mail.
  const launched = useInboxSessionOf(row?.handle);
  const pinThread = threadOf(launched?.agent ?? row?.agentRevision, row?.story ?? launched?.story);
  const pinAgent = pinThread.agentId || null;
  const pinStory = pinThread.storyId || null;
  // A CLI started by hand in the tab: no saved agent, so no earlier thread, only its session's.
  const startedByHand = useHandStartedCli(sessionId);
  const handCli = pinAgent ? null : startedByHand;
  // The Foreman's chat is its page's: the same thread (its earlier sessions' mail too, merged by
  // useForemanThread), the same pins (the page's team) and its one tab as the full view.
  const foreman = isForemanAgent(pinAgent);
  const agentThread = useMemo(
    () => (pinAgent && !foreman ? { agentId: pinAgent, storyId: pinStory } : null),
    [pinAgent, pinStory, foreman],
  );
  const { data, source, error, reload } = useAgentInbox(sessionId, agentThread);
  const handle = data?.handle ?? row?.handle ?? "";
  // A send goes to the handle the roster lists the running session under now. The thread read
  // may name a launch handle the app no longer knows (a restart whose launch restore has not
  // run), which no send can reach.
  const sendTo = row?.handle || handle;

  const roleSessions = data?.roleSessions ?? NO_ROLE_SESSIONS;
  const { anchor, threadKey } = useChatThread(sessionId, roleSessions, handle);
  const chatKey = JSON.stringify([teamKey, anchor]);
  const {
    messages,
    home,
    team,
    teamMessages,
    conversation,
    dir: rosterDir,
    roles,
    peers,
  } = useAgentConversation({
    data,
    source,
    handle,
    teamKey,
    chatKey,
  });
  return {
    row,
    launched,
    pinAgent,
    pinStory,
    handCli,
    foreman,
    data,
    source,
    error,
    reload,
    handle,
    sendTo,
    roleSessions,
    anchor,
    chatKey,
    threadKey,
    messages,
    home,
    team,
    teamMessages,
    conversation,
    dir: rosterDir,
    roles,
    peers,
  };
}

/**
 * The chat's anchor and thread key. The chat is the role's: its anchor is the role's first
 * session, kept across each handoff (the tile's session changes; its draft, scroll and team stay).
 * Its thread key, which pending sends, the stuck-to-bottom thread and the composer's draft are
 * keyed by, is that anchor, else (no role chain) the agent's handle.
 *
 * Both hold while a re-read comes back without the role's sessions (a busy agent's row or role
 * read churning): a key that flipped to the handle and back swapped the composer's draft under
 * the person's typing, and keys typed fast in between were lost.
 */
export function useChatThread(
  sessionId: string,
  roleSessions: readonly { sessionId: string }[],
  handle: string,
): { anchor: string; threadKey: string } {
  const [roleAnchor, setRoleAnchor] = useState(sessionId);
  const [roleChat, setRoleChat] = useState(false);
  const known = roleSessions.length > 0;
  const anchor =
    !known || roleSessions.some((s) => s.sessionId === roleAnchor)
      ? roleAnchor
      : (roleSessions[0]?.sessionId ?? roleAnchor);
  if (anchor !== roleAnchor) setRoleAnchor(anchor);
  if (known && !roleChat) setRoleChat(true);
  return { anchor, threadKey: known || roleChat ? anchor : handle };
}
