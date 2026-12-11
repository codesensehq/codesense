// SPDX-License-Identifier: MIT
import { toast } from "sonner";

import { showFromRemote } from "@/features/viewer/lib/remote-file-view";
import { openStoryWorkspaceInApp } from "@/features/viewer/lib/story-workspace-app";
import { locateAgentByAgentId } from "@/features/weft/lib/locate-agent";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useOrgStore } from "@/shared/stores/org-store";
import {
  resolveStoryPath,
  resolveStoryUpstream,
  type HumanMedia,
  type InboxTeam,
} from "@/tauri/commands";

import { sendAsHuman, type ConversationMessage } from "./api";
import { HUMAN, isRoleKey } from "./model";

/** Bring a session's terminal forward. */
export async function goToSession(handle: string): Promise<boolean> {
  try {
    const { located } = await locateAgentByAgentId(handle);
    // Not located: locateAgentByAgentId / showAgent already said why in a toast.
    return located;
  } catch (err) {
    // Callers fire and forget: a failed lookup says so instead of rejecting unhandled.
    toast(`Could not open that session: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** Open story `storyId` where its file opens (its team's story page, else as markdown). The
 *  path comes from the managed story cache, in the active org; a story it can't find says so.
 *  With tiles on it opens the story's one workspace instead, and the file, in the main view,
 *  only when that workspace did not open. */
export async function openStory(storyId: string): Promise<void> {
  try {
    if ((await tilesEnabled()) && (await openStoryWorkspaceInApp(storyId))) return;
    const resolved = await resolveStoryPath(storyId).catch(async (err: unknown) => {
      // Merged on the team's remote but not on this Mac yet: shown from there, read-only (D74).
      const message = err instanceof Error ? err.message : String(err);
      if (!message.startsWith("unavailable: no managed story")) throw err;
      await showFromRemote(() => resolveStoryUpstream(storyId));
      return null;
    });
    if (!resolved) return;
    const { storyFilePath, team } = resolved;
    const org = useOrgStore.getState().activeOrgSlug;
    if (!org) throw new Error("no active org");
    openFileInTeam({ org, team, path: storyFilePath });
  } catch (err) {
    toast(`Could not open ${storyId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * The team a message to `to` belongs in: where the latest message with it lives, else
 * `fallback`. A note to yourself goes to `fallback`: every message names the human on one side,
 * so the latest one says nothing about which team the note is for.
 */
export function teamFor(
  to: string,
  messages: readonly ConversationMessage[],
  fallback: InboxTeam | null,
): InboxTeam | null {
  if (to === HUMAN) return fallback;
  const role = isRoleKey(to) ? to.slice(1) : null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (role ? m.toRole === role : m.from === to || m.to === to) return m.team;
  }
  return fallback;
}

/** Send as the human. Success says nothing here: the chat shows the message and its Queued or
 *  Delivered mark. A failure is toasted, unless the surface says it (`onFailed`). */
export async function sendFromInbox(opts: {
  to: string;
  text: string;
  messages: readonly ConversationMessage[];
  fallbackTeam: InboxTeam | null;
  /** The team retained with an explicitly picked recipient. */
  team?: InboxTeam | null;
  /** The message being answered; the reply goes to its team. */
  inReplyTo?: ConversationMessage | null;
  /** A GIF sent with the text, or alone. */
  media?: HumanMedia | null;
  /** The tokens of the images dropped or pasted into the composer, in order, sent with the
   *  text or alone (never with `media`). */
  imageTokens?: readonly string[] | null;
  /** The sender's own name for the message: stored with it and shown again on every read, so
   *  the surface that sent it can match it to its pending row. */
  clientId?: string;
  /** Told the stored message's id once the send has gone through. */
  onStored?: (messageId: number) => void;
  /** Told why a send failed, for a surface that says so beside the message; no toast then, so
   *  a failure is reported once. `retryable` is false when the backend refused the message (the
   *  same send would be refused again), true when it could not be reached. */
  onFailed?: (why: string, retryable: boolean) => void;
}): Promise<boolean> {
  const { to, inReplyTo } = opts;
  // Blank lines around the message go; the first line's own indentation (code, a list) stays.
  const text = opts.text.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
  const media = opts.media ?? null;
  const imageTokens = opts.imageTokens?.length ? opts.imageTokens : null;
  if (!text.trim() && !media && !imageTokens) return false;
  const team = inReplyTo?.team ?? opts.team ?? teamFor(to, opts.messages, opts.fallbackTeam);
  const fail = (why: string, retryable: boolean, toastText = `Could not send: ${why}`) => {
    if (opts.onFailed) opts.onFailed(why, retryable);
    else toast(toastText);
    return false;
  };
  if (!team) return fail("no team to send it in", false, "Open a team to send from the inbox.");
  let result;
  try {
    result = await sendAsHuman(
      team,
      to,
      text,
      inReplyTo?.id ?? null,
      media,
      opts.clientId ?? null,
      imageTokens,
    );
  } catch (failure) {
    return fail(failure instanceof Error ? failure.message : String(failure), true);
  }
  if (result.status !== "sent") return fail(result.message, false);
  opts.onStored?.(result.messageId);
  return true;
}
