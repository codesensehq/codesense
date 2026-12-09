// SPDX-License-Identifier: MIT
import type { WorkspaceChatMessage } from "@/tauri/commands";
import type { MockEventBus } from "../mock-events";
import type { HandlerRegistry } from "../mock-router";

/** The story chat of `?harness=gif-composer`. */
export const GIF_COMPOSER_WS = "story:gif-composer";

/** The error a send shows with `&fail=1`. */
const GIF_COMPOSER_SEND_ERROR = "send failed: the chat couldn't be reached";

export function isGifComposerWorld(search: string): boolean {
  return new URLSearchParams(search).get("harness") === "gif-composer";
}

const AT = Date.UTC(2026, 10, 29, 9, 0);
const post = (messageId: number, from: string, text: string): WorkspaceChatMessage => ({
  messageId,
  workspaceId: GIF_COMPOSER_WS,
  from,
  fromName: from,
  createdAtMs: AT + messageId * 60_000,
  text,
  kind: "chat",
});

/** A 1×1 PNG, the preview of every image the harness stages. */
const MOCK_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

/** Each send, as the page asked for it, for the spec to read (`window.__gifComposerSends`). */
type GifComposerSend = Record<string, unknown>;

/**
 * The room's chat: four posts, the last a lone emoji, and a send that records its args and posts the text (or, with
 * `&fail=1`, refuses so the composer keeps the draft).
 */
export function gifComposerHandlers(events: MockEventBus, search: string): HandlerRegistry {
  const fail = new URLSearchParams(search).get("fail") === "1";
  const messages: WorkspaceChatMessage[] = [
    post(1, "builder", "The search box is wired to the provider; picks stage above the text."),
    post(2, "reviewer", "Checked the tile forms: the sheet covers the chat when it's short."),
    post(3, "builder", "Ready for a look."),
    post(4, "reviewer", "🎉"),
  ];
  const roleWorld = new URLSearchParams(search).get("role") === "1";
  // `&role=1`: the builder session also speaks as the coordinator role, under a persona name.
  if (roleWorld)
    messages.push({
      ...post(5, "builder", "Status: the picker is in review."),
      fromName: "Coordinator · Ada",
      fromRole: "coordinator",
      roleHolder: { session: "builder", build: "claude@4f2a1c" },
    });
  const sends: GifComposerSend[] = [];
  // Staged images by token: the alt each was staged with.
  const staged = new Map<string, string>();
  const ingest = (alt: string) => {
    const token = `mock-image-${staged.size + 1}`;
    staged.set(token, alt);
    return { token, alt, mime: "image/png", width: 1, height: 1, bytes: 68, preview: MOCK_PNG };
  };
  Object.assign(window, { __gifComposerSends: sends });
  return {
    // With `&role=1` the team has the coordinator role, and a `dev` role a session is also named for.
    ...(roleWorld
      ? {
          roles_list: () => [
            { id: "coordinator", name: "Coordinator", icon: null, defaultHandler: null },
            { id: "dev", name: "Dev", icon: null, defaultHandler: null },
          ],
        }
      : {}),
    workspace_chat_read: (args) => {
      const since = (args.since as number | null) ?? 0;
      const all = args.workspaceId === GIF_COMPOSER_WS ? messages : [];
      const page = all.filter((m) => m.messageId > since);
      return {
        workspaceId: args.workspaceId,
        messages: page.slice(0, (args.limit as number | null) ?? page.length),
        headId: all.length,
        archived: false,
        humanReadId: all.length,
      };
    },
    workspace_chat_mark_viewed: () => undefined,
    // The 1:1 chat's send (`host=dm`): recorded with the story chat's, refused the same way.
    send_inbox_as_human: (args) => {
      sends.push(args);
      if (fail) return { status: "invalid", message: GIF_COMPOSER_SEND_ERROR };
      return { status: "sent", messageId: 100 + sends.length };
    },
    workspace_chat_ingest_drop: (args) => ingest(String(args.path).split("/").pop() ?? "image"),
    workspace_chat_ingest_paste: () => ingest("Pasted image"),
    workspace_chat_send: (args) => {
      sends.push(args);
      if (fail) throw new Error(GIF_COMPOSER_SEND_ERROR);
      const id = messages.length + 1;
      const media = args.media as { alt?: string } | null;
      const tokens = Array.isArray(args.imageTokens)
        ? (args.imageTokens as string[])
        : args.imageToken
          ? [args.imageToken as string]
          : [];
      const images = tokens.flatMap((token) => staged.get(token) ?? []);
      const text =
        (args.text as string) ||
        (media ? `GIF · ${media.alt ?? ""}` : images.length ? `Image · ${images.join(", ")}` : "");
      messages.push({ ...post(id, "human", text), fromName: "You" });
      events.emit("codesense:workspace-chat-updated", { workspaceId: GIF_COMPOSER_WS, headId: id });
      return { messageId: id, createdAtMs: AT + id * 60_000, headId: id };
    },
  };
}
