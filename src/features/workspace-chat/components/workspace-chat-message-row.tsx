// SPDX-License-Identifier: MIT
import { memo } from "react";

import { AgentFaceView } from "@/features/viewer/components/agent-identity";
import { resolveAgentFace } from "@/features/viewer/lib/agent-list-view";
import type { PendingSend } from "@/shared/lib/pending-sends";
import { MessageMedia } from "@/features/inbox/components/message-media";
import { InboxMessageContent } from "@/features/weft/components/inbox-message-content";
import { workspaceChatReact, type WorkspaceChatMessage } from "@/tauri/commands";
import { MessageReactions } from "@/features/inbox/components/message-reactions";

import type { ChatIdentity } from "./workspace-chat-body";
import { chatMediaAttachments, chatMediaLoader } from "../lib/chat-media-loader";
import type { ChatFaceSize } from "../lib/chat-face-size";
import { formatMessageTime } from "../lib/format-time";
import { roleLabelColour } from "../lib/role-colour";
import { isLoneEmoji } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-core.js";

/** What hovering a role's name says: who holds the role, and on which build. */
function heldBy(holder: NonNullable<WorkspaceChatMessage["roleHolder"]>): string {
  return `held by ${holder.session}${holder.build ? ` · build ${holder.build}` : ""}`;
}

/** How tall a media-only message's image may be; click it for the full size. A message with
 *  text keeps the inbox's 280px box. */
const BARE_MEDIA_MAX_HEIGHT = 160;

export interface WorkspaceChatMessageRowProps {
  identity?: ChatIdentity;
  message: WorkspaceChatMessage;
  isLead: boolean;
  isHuman: boolean;
  avatarGlyph: string;
  roleColour: string;
  /** The side of the sender's face, in px; the chat sets it from its own width. */
  faceSize?: ChatFaceSize;
  /** The person's send this row stands for while the log does not show it yet. */
  send?: PendingSend;
  onRetry?: (clientId: string) => void;
  onDismiss?: (clientId: string) => void;
}

/**
 * SW-WC-3 — one chat row.
 *
 * Owns the WRAPPER (avatar + handle + timestamp); delegates the body to the
 * shipped `<InboxMessageContent>` per engine design §3.5 MANDATORY reuse
 * directive. The density-specific grammar is CSS-driven under the pane's
 * `data-density` attribute.
 *
 * `live` is intentionally not threaded for v1 (`InboxMessageContent`'s
 * `live` prop takes an `InboxTeam`, which workspace-chat doesn't carry) —
 * HTML bodies render through the sanitized path, matching agent-to-agent
 * behaviour in the inbox. A v2 story may widen the live-dashboard contract
 * so workspace-chat HTML to the human renders as a live dashboard too.
 */
export const WorkspaceChatMessageRow = memo(function WorkspaceChatMessageRow({
  identity,
  message,
  isLead,
  isHuman,
  avatarGlyph,
  roleColour,
  faceSize = 28,
  send,
  onRetry,
  onDismiss,
}: WorkspaceChatMessageRowProps): React.JSX.Element {
  // Set --wc-role (used by avatar + role pill), --wc-handle (used by handle
  // text), and --wc-mood (used by the mood dot in B). Mood is informational —
  // we don't know live session liveness here, so leave it at the muted
  // fallback the CSS carries.
  const style: React.CSSProperties = {
    ["--wc-role" as string]: identity?.color ?? roleColour,
    ["--wc-handle" as string]: identity?.color ?? roleColour,
    ["--wc-face" as string]: `${faceSize}px`,
  };
  const role = identity?.role?.trim();

  const pictures = chatMediaAttachments(message);
  const media = pictures.length > 0;
  const hasText = message.text.trim() !== "";
  // One to three emoji alone read as a reaction: drawn large (workspace-chat.css).
  const lone = !media && message.contentType !== "html" && isLoneEmoji(message.text);
  const name = message.fromRole
    ? message.fromName
    : (identity?.name ?? (isHuman ? message.fromName || "you" : message.fromName || message.from));

  // A role's message shows the role's name; the face is the persona's, else the agent's.
  const asRole = message.fromRole;
  const holder = message.roleHolder;
  const roleFace =
    asRole && holder?.avatar
      ? resolveAgentFace(
          {
            avatar: holder.avatar,
            agentRevision: undefined,
            handle: message.from,
            displayName: name,
          },
          { name },
        )
      : undefined;

  const classes = ["wc-msg"];
  if (isLead) classes.push("wc-msg--lead");
  else classes.push("wc-msg--follow");

  const dataAttrs: Record<string, string> = {};
  if (isHuman) dataAttrs["data-you"] = "true";
  if (send) {
    classes.push(`wc-msg--${send.status}`);
    dataAttrs["data-send"] = send.status;
  }

  return (
    <div
      className={classes.join(" ")}
      style={style}
      data-testid="workspace-chat-message"
      data-message-id={send ? undefined : message.messageId}
      {...dataAttrs}
    >
      <span className="wc-msg__ava" aria-hidden="true">
        <AgentFaceView
          face={
            roleFace ??
            identity?.face ?? {
              kind: "mark",
              text: identity?.initials ?? avatarGlyph,
              color: isHuman ? "var(--wc-accent)" : (identity?.color ?? roleColour),
            }
          }
          size={faceSize}
        />
      </span>
      <div className="wc-msg__body">
        <div className="wc-msg__hdr">
          <span
            className="wc-msg__handle"
            data-testid={asRole ? "workspace-chat-role-name" : undefined}
            title={asRole && holder ? heldBy(holder) : undefined}
          >
            {name}
          </span>
          {asRole && (
            <span className="wc-msg__rolechip" data-testid="workspace-chat-role-chip">
              role
            </span>
          )}
          {role && (
            <span
              className="wc-msg__rolelabel"
              data-testid="workspace-chat-role"
              style={{ ["--wc-rolelabel" as string]: roleLabelColour(role, message.from) }}
            >
              {role}
            </span>
          )}
          {identity ? (
            <>
              {identity.tag && <span className="wc-msg__tag">{identity.tag}</span>}
              {identity.machine && <span className="ibx-mtag">{identity.machine}</span>}
            </>
          ) : (
            <span className="wc-msg__role">{isHuman ? "you" : "crew"}</span>
          )}
          <time
            className="wc-msg__time"
            dateTime={new Date(message.createdAtMs).toISOString()}
            title={new Date(message.createdAtMs).toLocaleString()}
          >
            {formatMessageTime(message.createdAtMs)}
          </time>
        </div>
        <div
          className="wc-msg__content"
          // One to three emoji, or a picture alone, sit on the page with no bubble round them.
          data-bare={lone || (media && !hasText) ? "true" : undefined}
        >
          {lone ? (
            <div className="wc-msg__lone">
              <InboxMessageContent text={message.text} contentType={message.contentType} />
            </div>
          ) : (
            (hasText || !media) && (
              <InboxMessageContent text={message.text} contentType={message.contentType} />
            )
          )}
          {pictures.map((a, i) => (
            <MessageMedia
              key={`${i}:${a.sha256 ?? a.alt}`}
              a={a}
              loader={chatMediaLoader(message, identity?.machine)}
              sender={{ name, atMs: message.createdAtMs }}
              maxHeight={hasText ? undefined : BARE_MEDIA_MAX_HEIGHT}
            />
          ))}
          {!send && message.kind === "chat" && (
            <MessageReactions
              messageKey={message.messageId}
              reactions={message.reactions}
              own={isHuman}
              whose={isHuman ? "your message" : `${name}'s message`}
              onReact={(emoji, remove) =>
                workspaceChatReact(message.workspaceId, message.messageId, emoji, remove)
              }
            />
          )}
        </div>
        {send?.status === "failed" && (
          <div className="wc-msg__failed" role="alert">
            <span>Not sent{send.error ? `: ${send.error}` : ""}</span>
            {send.retryable && (
              <button type="button" onClick={() => onRetry?.(send.clientId)}>
                Retry
              </button>
            )}
            <button type="button" onClick={() => onDismiss?.(send.clientId)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
    </div>
  );
});
