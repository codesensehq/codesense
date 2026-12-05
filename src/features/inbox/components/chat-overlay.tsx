// SPDX-License-Identifier: MIT
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, X } from "lucide-react";

import { isForemanAgent, openForeman } from "@/features/foreman/open-foreman";
import { FOREMAN_TEAM, useForemanThread } from "@/features/foreman/use-foreman-thread";
import { RemoteServerUpdateAction } from "@/features/viewer/components/remote-server-update";
import { useAgentStatusOf } from "@/features/viewer/hooks/use-agent-status-of";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { useCliNeedsYou } from "@/features/viewer/lib/cli-workspace/store/terminal-tab-selectors";
import { formatElapsed } from "@/features/viewer/lib/agent-row-presentation";
import { cliLabel } from "@/features/viewer/lib/hand-agents";
import { useHandStartedCli } from "@/features/viewer/hooks/use-hand-started-cli";
import {
  showAgentCli,
  markAgentInboxRailComposeHandled,
  useAgentInboxRailComposeHandled,
  useAgentInboxRailStore,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { StatusMark } from "@/shared/components/status-mark";
import { useEqualSelector } from "@/shared/hooks/use-equal-selector";
import { useNow } from "@/shared/hooks/use-now";
import { structurallyEqual } from "@/shared/lib/structural-equal";
import { markOfAgentStatus } from "@/shared/lib/status-mark";
import { agentStatusWords } from "@/shared/lib/terminal-dot-words";
import { useCarriesAsk, useSubagentsOpen } from "@/shared/stores/agent-state-store";
import { useOrgStore } from "@/shared/stores/org-store";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { useOwnsScope } from "@/shared/lib/warm-scopes";
import { InboxMessageContent } from "@/features/weft/components/inbox-message-content";
import { markInboxMessageRead, type AgentPin, type AgentSessionRow } from "@/tauri/commands";

import type { ConversationMessage } from "../api";
import { goToSession, openStory } from "../actions";
import { threadOf } from "../lib/chat-core";
import { useAgentConversation } from "../hooks/use-agent-conversation";
import { useAgentPins } from "../hooks/use-agent-pins";
import { usePersonPins } from "../hooks/use-person-pins";
import { capLabel, pinTitleOf, quoteOf, whoPinned } from "../lib/person-pins";
import { useDocumentVisible } from "../hooks/use-document-visible";
import { useInboxSessionOf, useInboxSessionsStore } from "../hooks/use-inbox-sessions";
import { useMessageDelivery } from "../hooks/use-message-delivery";
import { useAgentInbox } from "../hooks/use-session-inbox";
import type { RoleSession } from "../lib/role-chat";
import { formatCost, modelLabel, useSessionRecord } from "../hooks/use-session-record";
import { openAgentFullView, teamAgentPage } from "../lib/agent-full-view";
import { createDeliveryTracker } from "../lib/delivery-marks";
import { mayCoverTakeFocus } from "../lib/overlay-focus";
import { overlayLayout, type OverlayRecordField } from "../lib/overlay-layout";
import { HUMAN, formatClock, labelOf, msgKey, participant, sameTeam } from "../model";
import { InboxViewProvider, type InboxView } from "./inbox-view-context";
import { ChatOverlayRooms } from "./chat-overlay-rooms";
import { GroupChatPane, type GroupRoom } from "./group-chat";
import { Ico, InboxLoading, MessageBody, ReadFailure, StaleNotice } from "./primitives";
import { PinBarNote } from "./person-pin";
import { PinPreview, type OwnPinCard } from "./pin-preview";
import { StoryPin, StorySheet, type ChatStory } from "./story-pin";
import { Conversation } from "./threads-lens";

const NO_ROWS: readonly AgentSessionRow[] = [];
const NO_ROLE_SESSIONS: readonly RoleSession[] = [];

/** What the CLI is waiting on, as the chat's chrome line says it. */
const CLI_NEEDS_WORDS = {
  permission: "it is asking for permission",
  startup: "it is on a startup screen",
  question: "it is asking a question",
} as const;

/**
 * An agent's chat on its own terminal tab: the conversation with you (the same thread its full
 * view shows), its pins as previews shaped by the pane, and a one-line composer. Every part
 * reads the pane's width and height through {@link overlayLayout}, so one markup serves a
 * 250 × 250 tile and a 900 × 250 strip. Shown, it covers its tab; flipped to the CLI, it stays
 * mounted out of sight (`visible` false). `slot` sits above the conversation, under the chat's
 * chrome lines: a card that answers for the CLI goes there. `rooms` (an agent tile's chat) puts
 * a Dev | Party switch in the head, between its own chat and its workspace's room. `activity`
 * (an agent tile's activity row) sits above the composer and takes the place of the head's
 * status word and the CLI's Input needed line; `composerClosed` stands in the composer's place.
 * `story` (a story or epic workspace's chat) pins the story first; it opens in the sheet, open
 * or shut for every chat of that workspace at once.
 */
export function ChatOverlay({
  tabId,
  sessionId,
  teamKey,
  composeRequest,
  size,
  visible = true,
  style,
  slot,
  rooms = false,
  activity,
  composerClosed,
  story,
}: {
  tabId: string;
  sessionId: string;
  teamKey: string;
  composeRequest: number;
  /** The overlay's own size: what its layout is read from. */
  size: { width: number; height: number };
  visible?: boolean;
  style?: React.CSSProperties;
  slot?: React.ReactNode;
  rooms?: boolean;
  activity?: React.ReactNode;
  composerClosed?: React.ReactNode;
  story?: ChatStory;
}) {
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
  // A CLI started by hand is named as its CLI ("Claude"), never by its session id.
  const name = row?.displayName || (handCli ? cliLabel(handCli) : handle || sessionId);
  const statusRows = useMemo(() => (row ? [row] : NO_ROWS), [row]);
  const statusOf = useAgentStatusOf(statusRows);
  const status = row ? statusOf(row) : null;
  const subagents = useSubagentsOpen(sessionId);
  const cliNeeds = useCliNeedsYou(sessionId);
  // A permission card in the slot answers for the CLI in place of the "Input needed" line.
  const carriesAsk = useCarriesAsk(sessionId);
  const rootRef = useRef<HTMLElement>(null);
  const layout = overlayLayout(size.width, size.height);
  const tall = layout.height === "tall";

  // The chat is the role's: its key is the role's first session, kept across each handoff (the
  // tile's session changes; its draft, scroll and team stay). With no role chain, the session's.
  const roleSessions = data?.roleSessions ?? NO_ROLE_SESSIONS;
  const [roleAnchor, setRoleAnchor] = useState(sessionId);
  const anchor = roleSessions.some((s) => s.sessionId === roleAnchor)
    ? roleAnchor
    : (roleSessions[0]?.sessionId ?? sessionId);
  if (anchor !== roleAnchor) setRoleAnchor(anchor);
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
  // Queued or Delivered on what you send here, by the kit's rule: each message's own
  // messageDelivery row where the host pushes it, else the lead's sessions() row.
  // Its own session's row and counts only: another agent's unread redraws no chat.
  const lead = useInboxSessionOf(handle);
  // A CLI started by hand has no roster name: its CLI's label stands in for its handle.
  const dir = useMemo(() => {
    if (!handCli || !handle) return rosterDir;
    const named = new Map(rosterDir);
    named.set(handle, { ...participant(rosterDir, handle), name: cliLabel(handCli) });
    return named;
  }, [rosterDir, handCli, handle]);
  const {
    thread,
    setupLive,
    sessions: foremanSessions,
  } = useForemanThread(foreman && handle ? handle : null, conversation);
  // While the page's hosted setup runs, its messages and cards are the full view's: the overlay
  // says so once, with Open full view. A published session that has since ended is not running.
  const setupRunning = useAgentListProjectionStore(
    (s) =>
      foreman && setupLive.some((h) => s.sessions?.some((r) => r.handle === h && r.alive) ?? false),
  );
  const pinTeam = foreman ? FOREMAN_TEAM : (team ?? home);
  const delivery = useMessageDelivery(team ?? home);
  const [tracked, setTracked] = useState({ chatKey, tracker: createDeliveryTracker() });
  if (tracked.chatKey !== chatKey) setTracked({ chatKey, tracker: createDeliveryTracker() });
  const tracker = tracked.tracker;
  // What the chat opens on is history: the tracker reads only once the thread has loaded.
  if (data !== null) tracker.observe(conversation, handle, lead);
  const marks = (m: ConversationMessage) =>
    tracker.markOf(m, lead, !team || sameTeam(m.team, team) ? (delivery.get(m.id) ?? null) : null);
  const view: InboxView = useMemo(
    () => ({
      me: HUMAN,
      targets: [handle],
      dir,
      messages: teamMessages,
      roles,
      held: [],
      // Per tab and role: a handoff keeps the draft; another agent in the tab starts afresh.
      drafts: `tab:${tabId}:${anchor}`,
      fallbackTeam: team ?? home,
      source,
      // Everything here goes to this agent: no Reply chips to aim elsewhere.
      replyTo: () => {},
      goTo: (key) => void goToSession(key),
    }),
    [handle, dir, teamMessages, roles, tabId, anchor, team, home, source],
  );

  // On screen, the chat reads what the agent sent you, as the rail did, its predecessors' mail
  // too (any address of the thread); nothing else is marked.
  const windowShown = useDocumentVisible();
  const marked = useRef(new Set<string>());
  useEffect(() => {
    if (!visible || source !== "live" || !windowShown) return;
    const box = rootRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return;
    for (const m of conversation) {
      const k = msgKey(m);
      if ((m.from !== handle && !peers.includes(m.from)) || !m.unread || marked.current.has(k))
        continue;
      marked.current.add(k);
      void markInboxMessageRead(m.team, m.id).catch(() => marked.current.delete(k));
    }
  }, [visible, source, windowShown, conversation, handle, peers]);

  // "Message this agent" from elsewhere focuses the composer once it shows.
  const composeHandled = useAgentInboxRailComposeHandled(sessionId);
  const loaded = data !== null;
  useEffect(() => {
    if (composeRequest <= composeHandled || !loaded) return;
    markAgentInboxRailComposeHandled(sessionId, composeRequest);
    requestAnimationFrame(() =>
      rootRef.current?.querySelector<HTMLTextAreaElement>(".ibx-comp textarea")?.focus(),
    );
  }, [composeRequest, composeHandled, loaded, sessionId]);

  // The room this session shares with the rest of its workspace: ⌘⌥G flips the chat to it.
  const workspaceId = lead?.chatWorkspaceId ?? row?.chatWorkspaceId;
  const room: GroupRoom | null = workspaceId
    ? {
        workspaceId,
        sessions: [
          {
            handle,
            name,
            unread: lead?.groupUnread ?? row?.groupUnread ?? 0,
            readId: lead?.groupReadId ?? row?.groupReadId ?? 0,
          },
        ],
      }
    : null;
  const [group, setGroup] = useState<{ session: string; shown: boolean; focus: number }>({
    session: anchor,
    shown: false,
    focus: 0,
  });
  // Another session starts on its own chat, with no pin open.
  const [openPin, setOpenPin] = useState<number | null>(null);
  if (group.session !== anchor) {
    setGroup({ session: anchor, shown: false, focus: 0 });
    setOpenPin(null);
  }
  const groupShown = group.shown && room !== null;
  const groupRequest = useAgentInboxRailStore((s) => s.bySession[sessionId]?.groupRequest ?? 0);
  const groupHandled = useAgentInboxRailStore((s) => s.bySession[sessionId]?.groupHandled ?? 0);
  const groupOpens = useAgentInboxRailStore((s) => s.bySession[sessionId]?.groupOpens === true);
  const roomKnown = useInboxSessionsStore((s) => s.sessions !== null);
  const hasRoom = room !== null;
  useEffect(() => {
    if (groupRequest <= groupHandled || !loaded || !roomKnown) return;
    const frame = requestAnimationFrame(() => {
      // A session with no room has nothing to open: the request ends here. Asked from the CLI,
      // the request shows the room (even the one the chat was on); asked on the chat, it flips.
      if (hasRoom)
        setGroup((g) =>
          g.shown && !groupOpens
            ? { ...g, shown: false, focus: 0 }
            : { ...g, shown: true, focus: g.focus + 1 },
        );
      useAgentInboxRailStore.getState().markGroupHandled(sessionId, groupRequest);
    });
    return () => cancelAnimationFrame(frame);
  }, [groupRequest, groupHandled, groupOpens, loaded, roomKnown, hasRoom, sessionId]);

  const {
    pins,
    error: pinsError,
    apply,
    retry: retryPins,
  } = useAgentPins(pinTeam, pinAgent, pinStory);
  const senderOf = (m: ConversationMessage) => labelOf(dir, m.from);
  // A pin's message as the thread holds it: for the Foreman, its merged thread (earlier
  // sessions' mail too), else the rest of its mail, in the pin team.
  const pinnedMessage = (id: number) =>
    foreman
      ? (thread.find((x) => x.id === id && sameTeam(x.team, FOREMAN_TEAM)) ??
        messages.find((x) => x.id === id && sameTeam(x.team, FOREMAN_TEAM)) ??
        null)
      : (messages.find((x) => x.id === id && (!team || sameTeam(x.team, team))) ?? null);
  // What a pin's message says: the thread's own row, else what the pins read says it is (a
  // concurrent seat's mail, which this seat's thread leaves out).
  const saidOf = (p: AgentPin) => pinnedMessage(p.messageId) ?? p.message;
  // A pin is named as its message: an HTML one by its summary, title or heading, never markup.
  const pinTitle = (p: AgentPin) => {
    const m = saidOf(p);
    return pinTitleOf(m, labelOf(dir, m.from));
  };
  // A pin sent without a preview (the person's) shows its message: quoted text or a page name.
  const ownCard = (p: AgentPin): OwnPinCard | null => {
    if (p.preview) return null;
    const m = saidOf(p);
    const who = labelOf(dir, m.from);
    const at = formatClock(m.createdAtMs);
    if (m.contentType === "html") return { kind: "name", meta: `Dashboard from ${who} · ${at}` };
    const pinnedBy = whoPinned(p.pinnedBy, (from) => labelOf(dir, from));
    return {
      kind: "quote",
      meta: `${who} · ${at} · Pinned by ${pinnedBy}`,
      rest: quoteOf(m, who).rest,
    };
  };
  // The story's sheet is the workspace's: every chat of it opens and shuts it together. Out
  // of sight, a chat shows its thread, so its sheet neither renders nor takes the keyboard.
  const storyWsId = story?.workspace.id ?? "";
  const storyFlag = useViewerStore((s) =>
    storyWsId ? (s.storySheetOpen[storyWsId] ?? false) : false,
  );
  const toggleStorySheet = useViewerStore((s) => s.toggleStorySheet);
  const storyOpen = storyFlag && visible;
  const storyKeys = useOwnsScope();
  const storyPinRef = useRef<HTMLButtonElement>(null);
  // One sheet at a time: the story opening (here or in a sibling chat) shuts an agent pin's.
  if (storyFlag && openPin !== null) setOpenPin(null);
  const opened = storyFlag ? null : (pins.find((p) => p.messageId === openPin) ?? null);
  const openedMessage = opened ? pinnedMessage(opened.messageId) : null;
  const pinRefs = useRef(new Map<number, HTMLButtonElement>());
  // The person pins this chat's messages into the same thread: Show pins goes to the strip.
  const personPins = usePersonPins({
    team: pinTeam,
    agentId: pinAgent,
    storyId: pinStory,
    pins,
    apply,
    sender: senderOf,
    labelOf: (from) => labelOf(dir, from),
    titleOf: (p) => p.preview?.shortName || pinTitle(p),
    ownOf: (p) => ownCard(p)?.kind ?? null,
    onShowPins: () => {
      const first = pins[0];
      if (first) pinRefs.current.get(first.messageId)?.focus();
    },
    visible,
  });
  const closePin = () => {
    const id = openPin;
    setOpenPin(null);
    if (id !== null) pinRefs.current.get(id)?.focus();
  };
  const openAgentPin = (id: number) => {
    if (storyWsId) toggleStorySheet(storyWsId, false);
    setOpenPin(id === openPin ? null : id);
  };
  const closeStory = () => {
    toggleStorySheet(storyWsId, false);
    storyPinRef.current?.focus();
  };
  // Shut from elsewhere (its key, a sibling overlay, another chat of the workspace) with the
  // keyboard inside it, the sheet would drop the focus to the page: it goes back to the pin.
  const focusInSheet = useRef(false);
  useEffect(() => {
    if (storyOpen || !focusInSheet.current) return;
    focusInSheet.current = false;
    const held = document.activeElement;
    if (storyKeys && (!held || held === document.body)) storyPinRef.current?.focus();
  }, [storyOpen, storyKeys]);
  // Open on a tall pane, the pins fold to the line above the sheet; shorter, the sheet takes
  // the chat's place. The story's sheet always takes the thread's place.
  const pinShape = (opened || storyOpen) && tall ? "line" : layout.pins;
  const sheetInPlace = storyOpen || (opened !== null && !tall);
  // In the chat's place the sheet leaves the composer: the person can still write (the
  // design: "the composer stays"), the room's as the chat's. A read that failed or is loading
  // has no composer to keep.
  const composerOnly = sheetInPlace && Boolean(data);
  // A small or short pane: the one-row composer.
  const compact = layout.width === "XS" || layout.height === "short";

  // The team's own agent page (teams.yml `agent_page:`); a team without one has no Full view.
  const agentPage = useOrgStore((state) =>
    team ? teamAgentPage(state.orgs, team.org, team.team) : null,
  );
  const toTerminal = () => showAgentCli(sessionId, "focus");

  // Covering the tab, the chat takes the keyboard from the terminal it hides: focus lands in
  // its composer once that shows (or on the chat itself while it loads), unless it is already
  // inside it (the chat itself, held while it loads, gives way to the composer). It never takes
  // the focus from an element outside its own pane.
  useEffect(() => {
    const root = rootRef.current;
    const held = document.activeElement;
    if (!visible || !root || (held !== root && root.contains(held))) return;
    if (!mayCoverTakeFocus(root, held)) return;
    const composer = root.querySelector<HTMLTextAreaElement>(".ibx-comp textarea");
    (composer ?? root).focus({ preventScroll: true });
  }, [visible, loaded, groupShown]);

  // Opened by its key, the sheet takes the keyboard as the chat would, from nothing outside.
  useEffect(() => {
    const root = rootRef.current;
    const held = document.activeElement;
    if (!storyOpen || !root || root.contains(held)) return;
    if (!mayCoverTakeFocus(root, held)) return;
    root
      .querySelector<HTMLElement>('[data-testid="chat-overlay-story-sheet"]')
      ?.focus({ preventScroll: true });
  }, [storyOpen]);

  const now = useNow(visible, 60_000);
  // An activity row says the state itself: the head does not repeat it.
  const statusWord = status && !activity ? agentStatusWords(status, subagents) : null;
  // The model, cost and files come from the agent's session record; a fact it does not have
  // is left out, never guessed.
  const facts = useSessionRecord(handle || null, sessionId);
  const storyId = row?.story ?? facts?.story ?? null;
  // A figure the record has only in part says so ("≥"), with the record's reason as its title.
  type RecordPart = { text: string; title?: string };
  const partial = (text: string, why: string | null): RecordPart =>
    why ? { text: `≥ ${text}`, title: why } : { text };
  const recordText: Partial<Record<OverlayRecordField, RecordPart | null>> = {
    model: facts?.model ? { text: modelLabel(facts.model) } : null,
    cost: facts?.costUsd != null ? partial(formatCost(facts.costUsd), facts.costPartial) : null,
    files: facts?.files
      ? partial(`${facts.files} ${facts.files === 1 ? "file" : "files"}`, facts.filesPartial)
      : null,
    time: ((t) => (t ? { text: t } : null))(formatElapsed(row?.startedAtMs ?? null, now)),
  };
  const recordParts: RecordPart[] = [
    ...(layout.statusInRecord && statusWord ? [{ text: statusWord }] : []),
    ...layout.recordFields
      .filter((f) => f !== "story")
      .map((f) => recordText[f])
      .filter((v): v is RecordPart => !!v),
  ];
  const record = (recordParts.length > 0 || storyId) && (
    <span className="ibx-ov-record" data-testid="chat-overlay-record">
      {recordParts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && " · "}
          {part.title ? <span title={part.title}>{part.text}</span> : part.text}
        </Fragment>
      ))}
      {storyId && (
        <>
          {recordParts.length > 0 && " · "}
          {/* The story's page, where its file opens. */}
          <a
            href="#"
            role="link"
            className="ibx-ov-story"
            onClick={(e) => {
              e.preventDefault();
              void openStory(storyId);
            }}
          >
            {storyId}
            <span aria-hidden> ↗</span>
          </a>
        </>
      )}
    </span>
  );
  const pinsFailed = pinsError && pins.length === 0;
  const pinsAlert = (
    <>
      <span>Couldn't read pins</span>
      <span aria-hidden>·</span>
      <button type="button" className="ibx-ov-pins-retry" onClick={retryPins}>
        Retry
      </button>
    </>
  );
  const button = (label: string, icon: typeof X, onClick: () => void, title = label) => (
    <button type="button" className="ibx-ov-btn" aria-label={label} title={title} onClick={onClick}>
      <Ico icon={icon} sm />
      {!layout.iconButtons && <span>{label}</span>}
    </button>
  );

  return (
    <InboxViewProvider value={view}>
      <aside
        ref={rootRef}
        className="ibx ibx-ov"
        aria-label={`Chat with ${name}`}
        data-testid="chat-overlay"
        data-session-id={sessionId}
        data-width={layout.width}
        data-height={layout.height}
        data-head={layout.head}
        data-record={layout.record}
        data-pins={pinShape}
        data-avatars={layout.avatars ? "true" : "false"}
        data-text={layout.textPx}
        style={{ ...style, fontSize: layout.textPx }}
        onFocus={(e) => {
          focusInSheet.current = !!(e.target as HTMLElement).closest(".ibx-ov-story-sheet");
        }}
        onKeyDown={(e) => {
          const t = e.target as HTMLElement;
          if (e.key !== "Escape") return;
          // From the composer (which leaves the box on Escape), it also closes an open pin when
          // there is no draft to lose.
          if (t.matches("input, textarea")) {
            const empty = (t as HTMLTextAreaElement).value === "";
            if (storyOpen && storyKeys && empty) closeStory();
            else if (opened && empty) closePin();
            return;
          }
          if (e.defaultPrevented) return;
          if (storyOpen && !storyKeys) return;
          e.preventDefault();
          if (storyOpen) closeStory();
          else if (opened) closePin();
          else if (groupShown) setGroup((g) => ({ ...g, shown: false }));
          else toTerminal();
        }}
      >
        <header className="ibx-ov-head">
          <div className="ibx-ov-line">
            {status && <StatusMark mark={markOfAgentStatus(status)} />}
            <span className="ibx-ov-name">{name}</span>
            {layout.showKind && row?.role && <span className="ibx-ov-kind">{row.role}</span>}
            {layout.head === "one-line" && !layout.statusInRecord && statusWord && (
              <span className="ibx-ov-now">{statusWord}</span>
            )}
            {layout.head === "one-line" && (
              <RemoteServerUpdateAction sessionId={sessionId} className="ibx-rh-update" />
            )}
            {layout.record === "in-head" && record}
            <span className="ibx-ov-sp" />
            {rooms && room && (
              <ChatOverlayRooms
                party={groupShown}
                onChange={(party) => setGroup((g) => ({ ...g, shown: party }))}
              />
            )}
            {foreman
              ? button("Full view", Maximize2, openForeman)
              : agentPage &&
                team &&
                handle &&
                button("Full view", Maximize2, () =>
                  openAgentFullView({ org: team.org, team: team.team, handle, page: agentPage }),
                )}
          </div>
          {layout.head === "two-line" && statusWord && (
            <div className="ibx-ov-now">
              {statusWord}
              <RemoteServerUpdateAction sessionId={sessionId} className="ibx-rh-update" />
            </div>
          )}
          {layout.record === "own-line" && record}
        </header>
        {pinsFailed && !story && (
          <div
            className="ibx-ov-pins ibx-ov-pins-failed"
            data-shape={pinShape}
            role="alert"
            data-testid="chat-overlay-pins-failed"
          >
            {pinsAlert}
          </div>
        )}
        {(story || pins.length > 0) && (
          <div
            className="ibx-ov-pins"
            data-shape={pinShape}
            role="group"
            // The count is the agent's pins only: the story pin is not one of them.
            aria-label={
              pins.length > 0 ? `Pinned, ${capLabel(pins.length).replace(" pinned", "")}` : "Pinned"
            }
          >
            {story && (
              <StoryPin
                ref={storyPinRef}
                story={story}
                shape={pinShape}
                open={storyOpen}
                onOpen={() => toggleStorySheet(storyWsId, !storyFlag)}
              />
            )}
            {/* Beside the story, the alert takes no row of its own. */}
            {story && pinsFailed && (
              <div
                className="ibx-ov-pins-failed"
                role="alert"
                data-testid="chat-overlay-pins-failed"
              >
                {pinsAlert}
              </div>
            )}
            {pins.map((p) => (
              <PinPreview
                key={p.messageId}
                ref={(el) => {
                  if (el) pinRefs.current.set(p.messageId, el);
                  else pinRefs.current.delete(p.messageId);
                }}
                pin={p}
                shape={pinShape}
                title={pinTitle(p)}
                own={ownCard(p)}
                fresh={personPins?.fresh === p.messageId}
                replacing={personPins?.replacing === p.messageId}
                tall={tall}
                open={p.messageId === openPin}
                onOpen={() => openAgentPin(p.messageId)}
                onUnpin={
                  personPins ? () => personPins.unpinPin(p, pinnedMessage(p.messageId)) : undefined
                }
              />
            ))}
            {personPins && <PinBarNote pins={personPins} />}
          </div>
        )}
        {story && storyOpen && <StorySheet story={story} onClose={closeStory} />}
        {opened && (
          <section
            className="ibx-ov-sheet"
            data-in-place={sheetInPlace ? "true" : "false"}
            aria-label={opened.preview?.shortName || pinTitle(opened)}
          >
            <div className="ibx-ov-sheet-h">
              <b>{opened.preview?.shortName || pinTitle(opened)}</b>
              <span className="ibx-ov-sp" />
              <button
                type="button"
                className="ibx-ov-btn"
                aria-label={`Close ${opened.preview?.shortName || pinTitle(opened)}`}
                onClick={closePin}
              >
                <Ico icon={X} sm />
              </button>
            </div>
            <div className="ibx-ov-sheet-b">
              {openedMessage ? (
                <MessageBody m={openedMessage} liveDashboards />
              ) : opened.message && pinTeam ? (
                // A concurrent seat's message: what the pins read says, an HTML one live.
                <InboxMessageContent
                  text={opened.message.text}
                  contentType={opened.message.contentType}
                  live={
                    opened.message.contentType === "html"
                      ? { team: pinTeam, messageId: opened.messageId, sender: opened.message.from }
                      : null
                  }
                />
              ) : (
                <span className="ibx-ov-gone">This view is no longer in the thread.</span>
              )}
            </div>
          </section>
        )}
        {setupRunning && (
          <div className="ibx-ov-setup" role="status" data-testid="chat-overlay-setup">
            <b>Setup is running</b>
            <span aria-hidden>·</span>
            <button type="button" className="ibx-ov-pins-retry" onClick={openForeman}>
              Open full view
            </button>
          </div>
        )}
        {cliNeeds && !activity && !(slot && carriesAsk) && (
          // Chrome, not a message: the CLI's own prompt, which only the CLI can answer.
          <div className="ibx-ov-needs" role="status" data-testid="chat-overlay-needs">
            <b>Input needed</b>
            <span aria-hidden>·</span>
            <span>{CLI_NEEDS_WORDS[cliNeeds]}</span>
            <button type="button" className="ibx-ov-pins-retry" onClick={toTerminal}>
              Show CLI
            </button>
          </div>
        )}
        {slot}
        {error && data && (
          <StaleNotice error={error} onRetry={() => void reload()} what="the chat" />
        )}
        {(!sheetInPlace || composerOnly) && (
          // Keyed by role: no draft or recipient carries into another agent's chat, and a
          // handoff keeps this one.
          <div className="ibx-body ibx-ov-chat" key={anchor}>
            {error && !data ? (
              <ReadFailure what={`${name}'s chat`} error={error} onRetry={() => void reload()} />
            ) : !data ? (
              <InboxLoading what={`${name}'s chat`} />
            ) : groupShown && room ? (
              <GroupChatPane
                room={room}
                // With rooms, the head's switch is the way back.
                onBack={rooms ? undefined : () => setGroup((g) => ({ ...g, shown: false }))}
                team={rooms ? team : undefined}
                focusRequest={group.focus}
                visible={visible}
                human
                threadHidden={composerOnly}
              />
            ) : (
              <Conversation
                thread={{ key: roleSessions.length > 0 ? anchor : handle, messages: thread }}
                who={handle}
                sessions={foreman ? foremanSessions : roleSessions}
                request={null}
                defaultTo={handle}
                quick
                avatars={layout.avatars}
                compact={compact}
                threadHidden={composerOnly}
                aboveComposer={activity}
                composerClosed={composerClosed}
                marks={marks}
                pins={personPins}
                // The placeholder and the route hint already say where a message goes.
                empty={
                  handCli ? (
                    <div className="ibx-empty" data-testid="chat-overlay-empty">
                      <strong>No messages with {cliLabel(handCli)} yet</strong>
                      <span>
                        {cliLabel(handCli)} was started by hand in this tab, so it has no earlier
                        thread. What you send here reaches it as inbox mail.
                      </span>
                    </div>
                  ) : (
                    <div className="ibx-empty" data-testid="chat-overlay-empty">
                      <strong>No messages yet</strong>
                    </div>
                  )
                }
              />
            )}
          </div>
        )}
      </aside>
    </InboxViewProvider>
  );
}
