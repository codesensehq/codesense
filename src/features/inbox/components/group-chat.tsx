// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronLeft, MessagesSquare } from "lucide-react";
import { useRoleConfigs } from "@/shared/hooks/use-role-configs";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useCurrentUser } from "@/shared/lib/get-current-user";
import type { HumanMedia, InboxTeam, SessionListRow, WorkspaceChatMessage } from "@/tauri/commands";
import {
  WorkspaceChatBody,
  type ChatIdentity,
} from "@/features/workspace-chat/components/workspace-chat-body";
import { WorkspaceChatCompose } from "@/features/workspace-chat/components/workspace-chat-compose";
import { WorkspaceChatArchiveBanner } from "@/features/workspace-chat/components/workspace-chat-archive-banner";
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import { resolveAgentFace } from "@/features/viewer/lib/agent-list-view";
import { buildTeamKey } from "@/shared/lib/team-key";
import { useWorkspaceChatActions } from "@/features/workspace-chat/hooks/use-workspace-chat-actions";
import { useWorkspaceChat } from "@/features/workspace-chat/hooks/use-workspace-chat";
import { useChatHumanView } from "@/features/workspace-chat/hooks/use-chat-human-view";
import { useRoomGifTeam } from "@/features/workspace-chat/hooks/use-room-gif-team";
import type { GifAdapterFactory } from "@/features/workspace-chat/lib/gif-act";
import { GIF_OTHER_TEAM } from "@/features/workspace-chat/lib/use-gif-compose";
import { useInboxSessions } from "../hooks/use-inbox-sessions";
import { roomName } from "../lib/room-label";
import { initials, middleTruncate, participant, sameTeam } from "../model";
import { mediaKind } from "./message-media";
import {
  inboxDrafts,
  useInboxView,
  type DraftGif,
  type InboxDraft,
  type InboxView,
} from "./inbox-view-context";
import { countLabel } from "../lib/count-label";
import { Ico, navRow } from "./primitives";
import "@/features/workspace-chat/workspace-chat.css";

export const groupKey = (workspaceId: string) => `group:${workspaceId}`;
export interface GroupRoom {
  workspaceId: string;
  sessions: Array<{ handle: string; name: string; unread: number; readId: number }>;
}
export const groupUnread = (room: GroupRoom) => Math.max(0, ...room.sessions.map((s) => s.unread));
export { countLabel };

/** How the group chat names a message's sender; only a remote session carries a machine tag. */
export function chatIdentity(
  view: Pick<InboxView, "dir" | "me">,
  from: string,
  fromName: string,
): ChatIdentity {
  const p = participant(view.dir, from);
  const name = view.dir.has(from) ? p.name : fromName || p.name;
  return {
    name,
    color: p.color,
    initials: initials(name),
    face:
      p.kind === "human"
        ? undefined
        : resolveAgentFace(
            { avatar: undefined, agentRevision: undefined, handle: from, displayName: name },
            { name },
          ),
    role: p.roles[0],
    tag: view.me === from ? "this session" : undefined,
    machine: p.machine,
  };
}

export function roomsForSessions(rows: readonly SessionListRow[]): GroupRoom[] {
  const rooms = new Map<string, GroupRoom>();
  for (const row of rows) {
    if (!row.chatWorkspaceId || !["running", "idle", "needs-you"].includes(row.state)) continue;
    const room = rooms.get(row.chatWorkspaceId) ?? {
      workspaceId: row.chatWorkspaceId,
      sessions: [],
    };
    room.sessions.push({
      handle: row.handle,
      name: row.displayName,
      unread: row.groupUnread ?? 0,
      readId: row.groupReadId ?? 0,
    });
    rooms.set(room.workspaceId, room);
  }
  return [...rooms.values()].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
}

/** "Scout, Quill and you". */
const andList = (names: readonly string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

export function useRoomLabel(workspaceId: string) {
  const workspaces = useViewerStore((s) => s.workspaces);
  return useMemo(() => {
    const storyId = workspaceId.startsWith("story:") ? workspaceId.slice(6) : null;
    const matches = (w: Workspace) =>
      w.id === workspaceId ||
      chatIdForWorkspace(w) === workspaceId ||
      Boolean(storyId && w.storyId === storyId);
    const ws = Object.values(workspaces).flat().find(matches);
    const keys = Object.keys(workspaces).filter((key) => workspaces[key]?.some(matches));
    const name = roomName(ws, storyId, workspaceId);
    return {
      name,
      short: ws?.storyId || storyId || middleTruncate(name, 24),
      /** The one team key whose workspaces hold the room; null at none or more than one. */
      teamKey: keys.length === 1 ? keys[0] : null,
    };
  }, [workspaces, workspaceId]);
}
export function GroupAvatar() {
  return (
    <span className="ibx-av group" aria-hidden="true">
      <Ico icon={MessagesSquare} />
    </span>
  );
}

export function GroupChip({
  room,
  selected,
  onOpen,
}: {
  room: GroupRoom;
  selected: boolean;
  onOpen: (keyboard: boolean) => void;
}) {
  const label = useRoomLabel(room.workspaceId);
  const unread = groupUnread(room);
  const names = room.sessions.map((s) => s.name).join(", ");
  return (
    <button
      type="button"
      className="ibx-chip group"
      aria-pressed={selected}
      title={`Group chat for ${label.short} — ${label.name}. ${unread} posts ${names} hasn't read. Reading here doesn't mark them read.`}
      aria-label={`Open the ${label.short} group chat, ${unread} unread for ${names}`}
      onClick={(e) => onOpen(e.detail === 0)}
    >
      <Ico icon={MessagesSquare} sm />
      {label.short}
      {unread > 0 && <span className="n">{countLabel(unread)}</span>}
    </button>
  );
}
/** A post's preview text: its text, or for a post that is only an image, "<kind> · <alt>". */
function preview(m: WorkspaceChatMessage): string {
  const a = m.attachments?.[0];
  return m.text.trim() || !a ? m.text : `${mediaKind(a)} · ${a.alt}`;
}

export function GroupRow({
  room,
  selected,
  onOpen,
  aggregate = false,
}: {
  room: GroupRoom;
  selected: boolean;
  onOpen: (keyboard: boolean) => void;
  aggregate?: boolean;
}) {
  const label = useRoomLabel(room.workspaceId);
  const chat = useWorkspaceChat(room.workspaceId);
  const last = chat.messages
    ? [...chat.messages].reverse().find((m) => m.kind === "chat")
    : undefined;
  const unread = groupUnread(room);
  return (
    <button
      type="button"
      className={unread ? "ibx-row unread" : "ibx-row"}
      aria-current={selected}
      data-thread={groupKey(room.workspaceId)}
      title={room.sessions.map((s) => `${s.name}: ${s.unread} unread`).join(" · ")}
      onClick={(e) => onOpen(e.detail === 0)}
      {...navRow(() => onOpen(true))}
    >
      <GroupAvatar />
      <div style={{ minWidth: 0 }}>
        <div className="l1">
          <span className="nm">{label.short}</span>
          {unread > 0 && <span className="cnt">{countLabel(unread)}</span>}
        </div>
        <div className="pv">
          {aggregate
            ? `${room.sessions.length} session${room.sessions.length === 1 ? "" : "s"} here`
            : last
              ? `${last.fromName}: ${preview(last)}`
              : "New chat"}
        </div>
      </div>
    </button>
  );
}

export function GroupChatPane({
  room,
  onBack,
  focusRequest = 0,
  visible = true,
  human = false,
  threadHidden = false,
  team,
  gifAdapter,
  party = false,
}: {
  room: GroupRoom;
  onBack?: () => void;
  focusRequest?: number;
  /** False hides the pane: its GIF picker closes, and a staged GIF stays. */
  visible?: boolean;
  human?: boolean;
  /** The room's team when the host knows it (a tile's agent, a story workspace). */
  team?: InboxTeam | null;
  /** The GIF picker's adapter (tests and the harness); the native one by default. */
  gifAdapter?: GifAdapterFactory;
  /** Something else takes the room's place (a pin opened on a short pane): its head and log
   *  are hidden, still mounted, and its composer stays. */
  threadHidden?: boolean;
  /** The room as its own Party tab: named for the workspace, its members listed, posts go to
   *  everyone. */
  party?: boolean;
}) {
  const label = useRoomLabel(room.workspaceId);
  const chat = useWorkspaceChat(room.workspaceId);
  const root = useRef<HTMLDivElement>(null);
  const user = useCurrentUser();
  const view = useInboxView();
  const drafts = inboxDrafts(view.drafts ?? "workspace-chat");
  const draftKey = groupKey(room.workspaceId);
  const subscribe = useCallback(
    (notify: () => void) =>
      drafts.subscribe((key) => {
        if (key === draftKey) notify();
      }),
    [drafts, draftKey],
  );
  const draftText = useSyncExternalStore(subscribe, () => drafts.get(draftKey)?.text ?? "");
  const draftMedia = useSyncExternalStore(subscribe, () => drafts.get(draftKey)?.media ?? null);
  const pending = useSyncExternalStore(subscribe, () => drafts.inFlight.has(draftKey));
  // Each edit keeps the rest of the draft (a staged GIF), and a draft with neither text nor GIF
  // is removed.
  const updateDraft = useCallback(
    (change: (draft: InboxDraft) => InboxDraft) => {
      const next = change(drafts.get(draftKey) ?? { text: "", to: null, inReplyTo: null });
      if (next.text || next.media) drafts.set(draftKey, next);
      else drafts.delete(draftKey);
      drafts.announce(draftKey);
    },
    [drafts, draftKey],
  );
  const setDraftText = useCallback<React.Dispatch<React.SetStateAction<string>>>(
    (next) =>
      updateDraft((d) => ({ ...d, text: typeof next === "function" ? next(d.text) : next })),
    [updateDraft],
  );
  const setDraftMedia = useCallback(
    (media: DraftGif | null) =>
      updateDraft(({ media: _old, ...d }) => (media ? { ...d, media } : d)),
    [updateDraft],
  );
  const [gifLocked, setGifLocked] = useState(false);
  // An in-flight send and a kept GIF hold the team too, so a failed send's GIF comes back
  // under the team it was sent with. A remount starts from the room's team, so a restored
  // draft from another team is still dropped.
  const gifTeam = useRoomGifTeam(
    room.workspaceId,
    team,
    label.teamKey,
    gifLocked || pending || draftMedia !== null,
  );
  const [stageError, setStageError] = useState<string | null>(null);
  // A GIF is sent only under the team its search used: one restored into a room that now
  // resolves to another team is dropped.
  useEffect(() => {
    if (draftMedia && gifTeam && !sameTeam(gifTeam, draftMedia.team)) {
      setDraftMedia(null);
      setStageError(GIF_OTHER_TEAM);
    }
  }, [draftMedia, gifTeam, setDraftMedia]);
  const allSessions = useInboxSessions();
  const members = allSessions
    ?.filter((s) => s.chatWorkspaceId === room.workspaceId && s.state !== "exited")
    .map((s) => s.displayName || s.handle);
  const agents = members?.length ?? room.sessions.length;
  const actions = useWorkspaceChatActions(
    room.workspaceId,
    label.name,
    view.fallbackTeam ? buildTeamKey(view.fallbackTeam.org, view.fallbackTeam.team) : "",
    chat,
  );
  const rolesTeam = team ?? view.fallbackTeam;
  const { roles: teamRoles } = useRoleConfigs(
    rolesTeam ? `${rolesTeam.org}:${rolesTeam.team}` : undefined,
  );
  const mentions = useMemo(
    () => ({
      roles: teamRoles.map((r) => ({ id: r.id, name: r.name })),
      sessions: room.sessions.map((s) => ({ handle: s.handle, name: s.name })),
    }),
    [teamRoles, room.sessions],
  );
  const sendDraft = async (text: string, media?: HumanMedia, imageTokens?: string[]) => {
    if (!media && !imageTokens?.length) {
      // Text shows in the log at once, pending, and goes behind the box, so the next message
      // can be written while this one lands. A failure stays on its row with its text.
      setStageError(null);
      drafts.delete(draftKey);
      drafts.announce(draftKey);
      actions.submit(text);
      return;
    }
    if (drafts.inFlight.has(draftKey)) return;
    const sent: InboxDraft = {
      ...(drafts.get(draftKey) ?? { to: null, inReplyTo: null }),
      text,
    };
    if (media && !(gifTeam && sent.media && sameTeam(gifTeam, sent.media.team))) {
      setDraftMedia(null);
      setStageError(GIF_OTHER_TEAM);
      throw new Error(GIF_OTHER_TEAM);
    }
    setStageError(null);
    drafts.inFlight.set(draftKey, sent);
    drafts.delete(draftKey);
    drafts.announce(draftKey);
    try {
      // A staged image goes with the room's team, which ingested it.
      const team = media
        ? sent.media?.team
        : imageTokens?.length
          ? (gifTeam ?? undefined)
          : undefined;
      await actions.send(text, media, team, imageTokens);
    } catch (error) {
      // A failed send returns to its room, with its GIF, including after the pane closed.
      // Anything written since it was submitted always wins.
      if (!drafts.has(draftKey)) {
        drafts.set(draftKey, sent);
        drafts.announce(draftKey);
      }
      throw error;
    } finally {
      drafts.inFlight.delete(draftKey);
      drafts.announce(draftKey);
    }
  };
  const humanAfter = useChatHumanView(room.workspaceId, chat, root, visible);
  const reader = room.sessions.reduce<GroupRoom["sessions"][number] | null>(
    (a, b) => (!a || b.unread > a.unread ? b : a),
    null,
  );
  const unread = groupUnread(room);
  const names = room.sessions.map((s) => s.name).join(", ");
  const loaded = chat.messages !== null;
  useEffect(() => {
    if (focusRequest > 0 && loaded)
      root.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus({ preventScroll: true });
  }, [focusRequest, loaded]);
  return (
    <div className="ibx-group-pane" ref={root} data-thread-hidden={threadHidden || undefined}>
      <div className="ibx-th-head" hidden={threadHidden}>
        {onBack && (
          <button
            type="button"
            className="ibx-iconbtn"
            aria-label="Back to the inbox"
            onClick={onBack}
          >
            <Ico icon={ChevronLeft} />
          </button>
        )}
        <GroupAvatar />
        <div style={{ minWidth: 0 }}>
          <div className="nm">{party ? `${label.name}'s Party chat` : label.name}</div>
          <div className="sub">
            {party ? (
              `${andList([...(members ?? room.sessions.map((s) => s.name)), "you"])}. Post to everyone; @mention an agent to wake it.`
            ) : (
              <>
                Group chat · {label.short} · you + {agents} agent{agents === 1 ? "" : "s"}
              </>
            )}
            {!human &&
              room.sessions.map((s) => (
                <span key={s.handle}>
                  {" "}
                  · {s.name}: {s.unread > 0 ? `hasn't read ${s.unread}` : "all read"}
                </span>
              ))}
          </div>
        </div>
      </div>
      <section className="wc" data-density="b" aria-label={`${label.short} group chat`}>
        <div className="ibx-group-log" hidden={threadHidden}>
          <WorkspaceChatBody
            messages={chat.messages}
            loading={chat.loading}
            error={chat.error}
            density="b"
            hidden={threadHidden}
            emptyState={
              party ? (
                <div className="wc-newchat">
                  <strong>A room nobody has posted in yet</strong>
                </div>
              ) : (
                <div className="wc-newchat">
                  <strong>New chat</strong>
                  <span>
                    {agents
                      ? `Everything posted here goes to everyone working in ${label.short}: you and ${agents} agent${agents === 1 ? "" : "s"} now, plus any agent that joins later.`
                      : `Everything posted here goes to every agent that works in ${label.short}, including ones that join later.`}
                  </span>
                </div>
              )
            }
            unreadAfter={human ? humanAfter : reader?.readId}
            unreadExclude={human ? "human" : reader?.handle}
            unreadLabel={
              human
                ? "New since you looked"
                : unread
                  ? `${unread} unread by ${reader?.name ?? names}`
                  : undefined
            }
            identify={(from, fromName) => chatIdentity(view, from, fromName)}
            pending={actions.pending}
            pendingName={user?.display_name || "you"}
            onRetry={actions.retry}
            onDismiss={actions.dismiss}
          />
        </div>
        {chat.archived ? (
          <WorkspaceChatArchiveBanner
            displayName={label.name}
            onUnarchive={actions.unarchive}
            onExport={actions.exportFn}
          />
        ) : (
          <WorkspaceChatCompose
            key={room.workspaceId}
            draft={{
              text: draftText,
              setText: setDraftText,
              media: draftMedia,
              setMedia: setDraftMedia,
            }}
            displayName={user?.display_name || "you"}
            sending={pending || actions.sending}
            error={stageError ?? actions.sendError}
            onDismissError={() => {
              setStageError(null);
              actions.dismissError();
            }}
            onSend={sendDraft}
            gifTeam={gifTeam}
            gifAdapter={gifAdapter}
            visible={visible}
            onLockChange={setGifLocked}
            mentions={mentions}
            placeholder={party ? "Message everyone…" : `Message everyone in ${label.short}…`}
          />
        )}
        {!human && (
          <div className="wc-foot-note">Reading here doesn't mark anything read for {names}.</div>
        )}
      </section>
    </div>
  );
}
