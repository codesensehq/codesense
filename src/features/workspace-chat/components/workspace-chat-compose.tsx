// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { HumanMedia, InboxTeam } from "@/tauri/commands";
import { IMAGE_LIMIT, useStagedImages } from "@/shared/hooks/use-staged-images";
import { useComposerFileDrop } from "@/shared/hooks/use-composer-file-drop";
import { nativeGifAdapter, type GifAdapterFactory } from "../lib/gif-act";
import { stopEscape, toHumanMedia, useGifCompose } from "../lib/use-gif-compose";
import { useEmojiCompose } from "../lib/use-emoji-compose";
import { AttachButton, ComposeTip, EmojiButton, GifIcon } from "./compose-buttons";
import { StagedImageChip, type StagedFile } from "./staged-image-chip";
import {
  activeMention,
  applyMention,
  mentionOptions,
  type MentionSources,
} from "../lib/mention-options";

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
  /** `media` is the staged GIF: its animated URL, description and where it came from.
   *  `imageTokens` are the staged images' (dropped or pasted), in order, never sent with
   *  `media`. */
  onSend: (text: string, media?: HumanMedia, imageTokens?: string[]) => Promise<void>;
  /** The room's team, which every GIF search and send uses. Null: no GIF button. */
  gifTeam?: InboxTeam | null;
  /** The picker's `act` and consent for a team; the native one by default. */
  gifAdapter?: GifAdapterFactory;
  /** False while the host is hidden: an open picker closes, and a staged GIF stays. */
  visible?: boolean;
  /** True while the picker is open or a GIF is staged, so the host holds the room's team. */
  onLockChange?: (locked: boolean) => void;
  /** The names an `@` offers: the repo's roles, then the room's sessions. Without them there
   *  is no list. */
  mentions?: MentionSources;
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
  mentions,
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
  // Staged images (dropped, pasted or chosen, up to 8) and a staged GIF replace each other.
  const stagedImages = useStagedImages();
  const { images } = stagedImages;
  const clearImages = stagedImages.clear;
  // A dropped, pasted or chosen file that isn't an image: its name, on a red chip that keeps
  // Send off until it is removed.
  const [refused, setRefused] = useState<string | null>(null);
  const [stageNote, setStageNote] = useState<string | null>(null);
  // A newly staged GIF, picked here or set in the host's draft, clears the image, the refused
  // file and the note. Adjusted during render, not in an effect.
  const [seenMedia, setSeenMedia] = useState(media);
  if (media !== seenMedia) {
    setSeenMedia(media);
    if (media) {
      clearImages();
      setRefused(null);
      setStageNote(null);
    }
  }
  const dropEnabled = useRef(visible && !sending);
  useEffect(() => {
    dropEnabled.current = visible && !sending;
  });
  const fileDrop = useComposerFileDrop({
    targetRef: formRef,
    enabledRef: dropEnabled,
    onStaged: (next, note) => {
      setMedia(null);
      setRefused(null);
      setStageNote(stagedImages.add(next) ? note : IMAGE_LIMIT);
      textareaRef.current?.focus();
    },
    onError: setStageNote,
    onRefused: (name) => {
      setMedia(null);
      clearImages();
      setStageNote(null);
      setRefused(name);
    },
  });
  const chips: StagedFile[] = refused
    ? [{ kind: "refused", name: refused }]
    : images.map((image) => ({ kind: "image", image }));

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // Auto-grow — same cheap pattern the inbox compose uses.
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  const trimmed = text.trim();
  const canSend = !sending && !refused && (trimmed.length > 0 || staged || images.length > 0);

  const handleSend = async () => {
    if (!canSend) return;
    const toSend = trimmed;
    const sentImages = images;
    const gif: HumanMedia | undefined =
      media && sentImages.length === 0 ? toHumanMedia(media) : undefined;
    try {
      await (sentImages.length > 0
        ? onSend(
            toSend,
            undefined,
            sentImages.map((image) => image.token),
          )
        : onSend(toSend, gif));
      setText((current) => (current.trim() === toSend ? "" : current));
      if (gif) setMedia(null);
      stagedImages.removeSent(sentImages);
      setStageNote(null);
    } catch {
      // Error is already surfaced by the parent via the `error` prop; don't
      // clear the text or the GIF so the user can retry/edit.
    }
  };

  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const word = mentions ? activeMention(text, caret) : null;
  const options =
    mentions && word && word.start !== dismissedAt ? mentionOptions(word.query, mentions) : [];
  const chosen = Math.min(picked, Math.max(0, options.length - 1));
  const choose = (index: number) => {
    const option = options[index];
    if (!option || !word) return;
    const next = applyMention(text, caret, word.start, option);
    setText(next.text);
    setCaret(next.caret);
    setPicked(0);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (error) onDismissError();
    if (options.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : options.length - 1;
        setPicked((chosen + step) % options.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        choose(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissedAt(word?.start ?? null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSend();
    }
  };

  const errorMessage = error === ARCHIVED_ERROR ? null : error;
  const gifLabel = staged ? "Replace GIF" : "Add a GIF";

  return (
    <form
      ref={formRef}
      className="wc-compose"
      data-testid="workspace-chat-compose"
      data-narrow={form.narrow || undefined}
      data-drop-over={fileDrop.isDragOver || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        void handleSend();
      }}
    >
      {gifTeam && <div ref={anchorRef} className="wc-gif-anchor" onKeyDown={onAnchorKeyDown} />}
      <div ref={emojiHostRef} className="wc-emoji-anchor" onKeyDown={onEmojiHostKeyDown} />
      <div className="wc-compose__field">
        {fileDrop.isDragOver && (
          <div className="wc-compose__drop" data-testid="workspace-chat-drop-zone">
            Drop to attach · Images up to 8 MB
          </div>
        )}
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
        {chips.length > 0 && (
          <div className="wc-gif-stage cs-staged-images">
            {chips.map((chip) => (
              <StagedImageChip
                key={chip.kind === "image" ? chip.image.token : "refused"}
                staged={chip}
                testId="workspace-chat-image"
                onRemove={() => {
                  if (chip.kind === "image") stagedImages.remove(chip.image.token);
                  else setRefused(null);
                  setStageNote(null);
                  textareaRef.current?.focus();
                }}
              />
            ))}
          </div>
        )}
        {options.length > 0 && (
          <ul className="wc-mention" role="listbox" aria-label="Mention" data-testid="mention-list">
            {options.map((o, i) => (
              <li
                key={`${o.kind}:${o.insert}`}
                role="option"
                aria-selected={i === chosen}
                className="wc-mention__opt"
                data-kind={o.kind}
                // Mouse-down, not click: the box keeps its focus and caret.
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(i);
                }}
              >
                <span>{o.label}</span>
                <span className="wc-mention__kind">{o.detail}</span>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={textareaRef}
          // The person's own composer: an agent may type here only when the person is chatting
          // with it (the engine's confirm policy), never a background agent.
          data-cs-confirm="composer"
          className="wc-compose__textarea"
          rows={2}
          value={text}
          placeholder={placeholder}
          aria-label="Compose message"
          // Not `disabled`: a disabled box drops focus, and the person writes on.
          readOnly={sending}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
            setPicked(0);
            setDismissedAt(null);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={handleKeyDown}
          onPaste={fileDrop.onPaste}
        />
        {stageNote && (
          <div className="wc-compose__error" role="status" data-testid="workspace-chat-stage-note">
            <AlertIcon />
            <span>{stageNote}</span>
          </div>
        )}
        {errorMessage && (
          <div className="wc-compose__error" role="alert">
            <AlertIcon />
            <span>{errorMessage}</span>
          </div>
        )}
        <div className="wc-compose__foot">
          <AttachButton
            className="wc-gif-btn wc-attach-btn"
            disabled={sending}
            onFile={fileDrop.attach}
          />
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
