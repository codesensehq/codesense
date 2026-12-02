// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from "react";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { HumanMedia, InboxTeam } from "@/tauri/commands";
import { nativeGifAdapter, type GifAdapterFactory } from "../lib/gif-act";
import { stopEscape, toHumanMedia, useGifCompose } from "../lib/use-gif-compose";
import { useEmojiCompose } from "../lib/use-emoji-compose";
import { ComposeTip, EmojiButton, GifIcon } from "./compose-buttons";

export { GIF_POPOVER_ROOM_PX } from "../lib/use-gif-compose";

/** Error strings the engine (`workspace_chat_send`) carries. SW-WC-2 handoff:
 *  the Tauri path emits `workspace archived` as its one distinguished refusal;
 *  anything else is treated as generic. */
export const ARCHIVED_ERROR = "workspace archived";
export const NO_ENGINE_ERROR = "workspace chat engine not installed";

export interface WorkspaceChatComposeProps {
  placeholder?: string;
  /** The host's draft. With `setMedia`, the staged GIF lives in it too, so it outlives the
   *  composer and a failed send. */
  draft?: {
    text: string;
    setText: React.Dispatch<React.SetStateAction<string>>;
    media?: DraftGif | null;
    setMedia?: (media: DraftGif | null) => void;
  };
  displayName: string;
  sending: boolean;
  error: string | null;
  onDismissError: () => void;
  /** `media` is the staged GIF: its animated URL, description and where it came from. */
  onSend: (text: string, media?: HumanMedia) => Promise<void>;
  /** The room's team, which every GIF search and send uses. Null: no GIF button. */
  gifTeam?: InboxTeam | null;
  /** The picker's `act` and consent for a team; the native one by default. */
  gifAdapter?: GifAdapterFactory;
  /** False while the host is hidden: an open picker closes, and a staged GIF stays. */
  visible?: boolean;
  /** True while the picker is open or a GIF is staged, so the host holds the room's team. */
  onLockChange?: (locked: boolean) => void;
}

/**
 * SW-WC-3 — the human compose box (markdown, plus one GIF).
 *
 * - Enter sends, Shift+Enter inserts a newline — matches both inbox and
 *   every other v1 compose box in the app.
 * - The GIF button opens the kit's GIF picker (`gif-picker.js`, the Inbox pane's) as a popover
 *   above the box, or as a sheet over the whole chat when the chat is too short or narrow for
 *   it. A pick is staged between "posting as" and the text, described by its title (⋯ › Edit
 *   description changes that), and is sent with the text or alone.
 * - A send that returns `"workspace archived"` triggers the archive banner
 *   via the parent — this component surfaces the
 *   generic error; the pane itself swaps compose → banner when the archive
 *   flag flips.
 */
export function WorkspaceChatCompose({
  placeholder = "Say something to the crew…",
  draft,
  displayName,
  sending,
  error,
  onDismissError,
  onSend,
  gifTeam = null,
  gifAdapter = nativeGifAdapter,
  visible = true,
  onLockChange,
}: WorkspaceChatComposeProps): React.JSX.Element {
  const [localText, setLocalText] = useState("");
  const { text, setText } = draft ?? { text: localText, setText: setLocalText };
  const [localMedia, setLocalMedia] = useState<DraftGif | null>(null);
  const media = draft?.setMedia ? (draft.media ?? null) : localMedia;
  const setMedia = draft?.setMedia ?? setLocalMedia;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const {
    formRef,
    gifButtonRef,
    anchorRef,
    stageHostRef,
    pickerOpen,
    form,
    sheet,
    staged,
    onAnchorKeyDown,
    toggle,
    onButtonKeyDown,
  } = useGifCompose({ media, setMedia, gifTeam, gifAdapter, visible, onLockChange, textareaRef });
  const {
    hostRef: emojiHostRef,
    buttonRef: emojiButtonRef,
    open: emojiOpen,
    toggle: toggleEmoji,
    onButtonKeyDown: onEmojiButtonKeyDown,
    onHostKeyDown: onEmojiHostKeyDown,
  } = useEmojiCompose({ textareaRef, onChange: setText, visible, sheet });

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // Auto-grow — same cheap pattern the inbox compose uses.
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const trimmed = text.trim();
  const canSend = !sending && (trimmed.length > 0 || staged);

  const handleSend = useCallback(async () => {
    if (!canSend) return;
    const toSend = trimmed;
    const gif: HumanMedia | undefined = media ? toHumanMedia(media) : undefined;
    try {
      await onSend(toSend, gif);
      setText((current) => (current.trim() === toSend ? "" : current));
      if (gif) setMedia(null);
    } catch {
      // Error is already surfaced by the parent via the `error` prop; don't
      // clear the text or the GIF so the user can retry/edit.
    }
  }, [canSend, media, onSend, trimmed, setText, setMedia]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (error) onDismissError();
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void handleSend();
      }
    },
    [error, handleSend, onDismissError],
  );

  const errorMessage = error === ARCHIVED_ERROR ? null : error;
  const gifLabel = staged ? "Replace GIF" : "Add a GIF";

  return (
    <form
      ref={formRef}
      className="wc-compose"
      data-testid="workspace-chat-compose"
      data-narrow={form.narrow || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        void handleSend();
      }}
    >
      {gifTeam && <div ref={anchorRef} className="wc-gif-anchor" onKeyDown={onAnchorKeyDown} />}
      <div ref={emojiHostRef} className="wc-emoji-anchor" onKeyDown={onEmojiHostKeyDown} />
      <div className="wc-compose__field">
        <div className="wc-compose__who">
          posting as <b>{displayName}</b>
        </div>
        <div
          ref={stageHostRef}
          className="wc-gif-stage"
          hidden={!staged}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            stopEscape(e);
            textareaRef.current?.focus();
          }}
        />
        <textarea
          ref={textareaRef}
          className="wc-compose__textarea"
          rows={2}
          value={text}
          placeholder={placeholder}
          aria-label="Compose message"
          // Not `disabled`: a disabled box drops focus, and the person writes on.
          readOnly={sending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        {errorMessage && (
          <div className="wc-compose__error" role="alert">
            <AlertIcon />
            <span>{errorMessage}</span>
          </div>
        )}
        <div className="wc-compose__foot">
          {gifTeam && (
            <ComposeTip label={gifLabel}>
              <button
                ref={gifButtonRef}
                type="button"
                className="wc-gif-btn"
                aria-label={gifLabel}
                aria-haspopup="dialog"
                aria-expanded={pickerOpen}
                disabled={sending}
                data-testid="workspace-chat-gif"
                onClick={toggle}
                onKeyDown={onButtonKeyDown}
              >
                <GifIcon />
              </button>
            </ComposeTip>
          )}
          <EmojiButton
            ref={emojiButtonRef}
            className="wc-gif-btn wc-emoji-btn"
            open={emojiOpen}
            disabled={sending}
            onClick={toggleEmoji}
            onKeyDown={onEmojiButtonKeyDown}
          />
          <span className="wc-compose__hint">
            <span>
              <kbd>{formatKeystrokeDisplay("Enter")}</kbd> send
            </span>
            <span>
              <kbd>{formatKeystrokeDisplay("Shift+Enter")}</kbd> newline
            </span>
          </span>
          <button
            type="submit"
            className="wc-compose__send"
            disabled={!canSend}
            data-testid="workspace-chat-send"
          >
            <SendIcon />
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
    </form>
  );
}

function AlertIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M8 1.75 14.5 13.5h-13L8 1.75Z" strokeLinejoin="round" />
      <path d="M8 6v3.5M8 11.4v.1" strokeLinecap="round" />
    </svg>
  );
}

function SendIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <path d="M3 10h12m0 0-4-4m4 4-4 4" />
    </svg>
  );
}
