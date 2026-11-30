// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from "react";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { TILE_XS_BELOW_PX } from "@/shared/tiling/size-class";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { HumanMedia, InboxTeam } from "@/tauri/commands";
import {
  mountGifPicker,
  mountGifStage,
  type GifPicker,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/gif-picker.js";
// The kit's picker and stage styles, mounted with styles:false; `.wc-compose` maps their tokens.
import "../../../../src-tauri/src/http/routes/dashboard_kit/chat.css";
import { nativeGifAdapter, type GifAdapterFactory } from "../lib/gif-act";

/** Error strings the engine (`workspace_chat_send`) carries. SW-WC-2 handoff:
 *  the Tauri path emits `workspace archived` as its one distinguished refusal;
 *  anything else is treated as generic. */
export const ARCHIVED_ERROR = "workspace archived";
export const NO_ENGINE_ERROR = "workspace chat engine not installed";

/** Under this height the chat (`.wc`) can't hold the GIF popover above its composer, so the
 *  picker becomes a sheet over the whole chat. It does the same under `TILE_XS_BELOW_PX` wide. */
export const GIF_POPOVER_MIN_PX = 440;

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
  /** `media` is the staged GIF: its animated URL, alt text and where it came from. */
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

const stopEscape = (e: React.KeyboardEvent) => {
  e.preventDefault();
  e.stopPropagation();
  // Native listeners above the app's root (an agent's Interrupt) don't hear it either.
  e.nativeEvent.stopPropagation();
};

/**
 * SW-WC-3 — the human compose box (markdown, plus one GIF).
 *
 * - Enter sends, Shift+Enter inserts a newline — matches both inbox and
 *   every other v1 compose box in the app.
 * - The GIF button opens the kit's GIF picker (`gif-picker.js`, the Inbox pane's) as a popover
 *   above the box, or as a sheet over the whole chat when the chat is too short or narrow for
 *   it. A pick is staged between "posting as" and the text with its required alt text, and is
 *   sent with the text or alone.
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
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const gifButtonRef = useRef<HTMLButtonElement>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const stageHostRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<GifPicker | null>(null);
  // A close the person didn't make in the picker (the button's toggle, the host hiding):
  // focus stays where it is.
  const quietClose = useRef(false);
  const focusAltNext = useRef(false);
  const latest = useRef({ media, setMedia });
  useEffect(() => {
    latest.current = { media, setMedia };
  });
  const [pickerOpen, setPickerOpen] = useState(false);
  const [altFocused, setAltFocused] = useState(false);
  const [form, setForm] = useState({ narrow: false, sheet: false });

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    // Auto-grow — same cheap pattern the inbox compose uses.
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text]);

  // The chat's own size, not a tile's size class: the overlay sizes itself, and a body outside
  // the tiling has no size context.
  useEffect(() => {
    const wc = formRef.current?.closest<HTMLElement>(".wc");
    if (!wc || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const box = entries[entries.length - 1]?.contentRect;
      if (!box) return;
      const narrow = box.width < TILE_XS_BELOW_PX;
      const sheet = narrow || box.height < GIF_POPOVER_MIN_PX;
      setForm((f) => (f.narrow === narrow && f.sheet === sheet ? f : { narrow, sheet }));
    });
    observer.observe(wc);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const wc = formRef.current?.closest<HTMLElement>(".wc");
    if (!wc || !form.sheet) return;
    wc.setAttribute("data-gif-sheet", "");
    return () => wc.removeAttribute("data-gif-sheet");
  }, [form.sheet]);

  const teamOrg = gifTeam?.org;
  const teamName = gifTeam?.team;
  useEffect(() => {
    const host = anchorRef.current;
    const anchor = gifButtonRef.current;
    if (!teamOrg || !teamName || !host || !anchor) return;
    const team = { org: teamOrg, team: teamName };
    const adapter = gifAdapter(team);
    const picker = mountGifPicker(host, {
      act: adapter.act,
      uiState: adapter.uiState,
      openSettings: adapter.openSettings,
      anchor,
      styles: false,
      onStage: (pick) => {
        focusAltNext.current = true;
        latest.current.setMedia({ ...pick, team });
      },
      onClose: (reason) => {
        setPickerOpen(false);
        const quiet = quietClose.current;
        quietClose.current = false;
        // A pick moves focus to the alt field, and an outside click leaves it where it went.
        if (quiet || reason === "pick" || reason === "outside") return;
        textareaRef.current?.focus();
      },
    });
    pickerRef.current = picker;
    return () => {
      quietClose.current = true;
      picker.destroy();
      quietClose.current = false;
      if (pickerRef.current === picker) pickerRef.current = null;
    };
  }, [teamOrg, teamName, gifAdapter]);

  useEffect(() => {
    if (visible || !pickerRef.current?.isOpen()) return;
    quietClose.current = true;
    pickerRef.current.close();
  }, [visible]);

  const stageKey = media ? `${media.provider}:${media.id}:${media.url}` : null;
  useEffect(() => {
    const host = stageHostRef.current;
    const pick = latest.current.media;
    if (!host || !pick) return;
    const stage = mountGifStage(host, {
      pick,
      styles: false,
      onRemove: () => {
        latest.current.setMedia(null);
        textareaRef.current?.focus();
      },
      onChange: () => {
        const current = latest.current.media;
        if (current) latest.current.setMedia({ ...current, alt: stage.alt() });
      },
      onEnter: () => textareaRef.current?.focus(),
    });
    if (focusAltNext.current) {
      focusAltNext.current = false;
      stage.focusAlt();
    }
    return () => stage.clear();
  }, [stageKey]);

  const staged = media !== null;
  useEffect(() => onLockChange?.(pickerOpen || staged), [onLockChange, pickerOpen, staged]);

  const trimmed = text.trim();
  const altOk = !media || media.alt.trim().length > 0;
  const canSend = !sending && altOk && (trimmed.length > 0 || staged);

  const handleSend = useCallback(async () => {
    if (!canSend) return;
    const toSend = trimmed;
    const gif: HumanMedia | undefined = media
      ? { url: media.url, alt: media.alt.trim(), provider: media.provider, providerId: media.id }
      : undefined;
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
      {gifTeam && <div ref={anchorRef} className="wc-gif-anchor" />}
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
          onFocus={(e) => setAltFocused(e.target instanceof HTMLInputElement)}
          onBlur={() => setAltFocused(false)}
        />
        <textarea
          ref={textareaRef}
          className="wc-compose__textarea"
          rows={2}
          value={text}
          placeholder={placeholder}
          aria-label="Compose message"
          disabled={sending}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
        />
        <div className="wc-compose__foot">
          {gifTeam && (
            <button
              ref={gifButtonRef}
              type="button"
              className="wc-gif-btn"
              aria-label={gifLabel}
              title={gifLabel}
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              disabled={sending}
              data-testid="workspace-chat-gif"
              onClick={() => {
                const picker = pickerRef.current;
                if (!picker) return;
                if (picker.isOpen()) quietClose.current = true;
                picker.toggle();
                setPickerOpen(picker.isOpen());
              }}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !pickerRef.current?.isOpen()) return;
                stopEscape(e);
                pickerRef.current.close();
              }}
            >
              <GifIcon />
            </button>
          )}
          <span className="wc-compose__hint">
            {altFocused ? (
              <span>
                <kbd>{formatKeystrokeDisplay("Enter")}</kbd> go to your message
              </span>
            ) : (
              <>
                <span>
                  <kbd>{formatKeystrokeDisplay("Enter")}</kbd> send
                </span>
                <span>
                  <kbd>{formatKeystrokeDisplay("Shift+Enter")}</kbd> newline
                </span>
              </>
            )}
          </span>
          {errorMessage && (
            <span className="wc-compose__error" role="alert">
              {errorMessage}
            </span>
          )}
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

function GifIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="5" width="20" height="14" rx="2.5" />
      <text x="12" y="15" textAnchor="middle">
        GIF
      </text>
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
