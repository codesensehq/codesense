// SPDX-License-Identifier: MIT
import { useEffect, useRef, useState } from "react";
import { Smile } from "lucide-react";
import { insertAt } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-core.js";
import {
  mountEmojiPicker,
  type EmojiPick,
  type EmojiPicker,
  type EmojiRecent,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-picker.js";
import {
  mountEmojiShortcodes,
  type EmojiShortcodes,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-shortcodes.js";
import emojiUrl from "../../../../src-tauri/src/http/routes/dashboard_kit/emoji.json?url";
// The kit's picker styles, mounted with styles:false; each composer maps their tokens.
import "../../../../src-tauri/src/http/routes/dashboard_kit/chat.css";

/** The kit's emoji data, read once for every composer; a failed read is tried again. */
let emojiData: Promise<unknown> | null = null;
function loadEmojiData(): Promise<unknown> {
  emojiData ??= fetch(emojiUrl)
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    })
    .catch((e: unknown) => {
      emojiData = null;
      throw e;
    });
  return emojiData;
}

/** What Recent shows (newest first) and the skin tone, shared by every composer this session. */
const RECENT_MAX = 16;
let recents: EmojiRecent[] = [];
let tone = 0;
function remember(item: EmojiPick) {
  recents = [item, ...recents.filter((r) => r.e !== item.e)].slice(0, RECENT_MAX);
}

/**
 * The composers' emoji button and the kit's All emoji picker (`emoji-picker.js`, the Inbox
 * pane's), mounted in `hostRef` above the composer. A pick goes in at the textarea's caret (over
 * a selection) and focus goes back to it; Esc in the picker, or on the button while it is open,
 * closes it there too, and stops, so nothing above the composer hears it. The textarea also gets
 * the kit's `:` shortcode list (`emoji-shortcodes.js`) in the same host, sharing Recent and tone.
 */
export function useEmojiCompose({
  textareaRef,
  onChange,
  disabled = false,
  visible = true,
  className,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The draft with the pick in it. */
  onChange: (value: string) => void;
  disabled?: boolean;
  /** False while the host is hidden: an open picker closes. */
  visible?: boolean;
  className: string;
}): { hostRef: React.RefObject<HTMLDivElement | null>; button: React.JSX.Element } {
  const hostRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<EmojiPicker | null>(null);
  const shortcodesRef = useRef<EmojiShortcodes | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    const anchor = buttonRef.current;
    if (!host || !anchor) return;
    const focusBox = () => textareaRef.current?.focus();
    const picker = mountEmojiPicker(host, {
      load: loadEmojiData,
      anchor,
      styles: false,
      recents: () => recents,
      tone: () => tone,
      onTone: (next) => {
        tone = next;
      },
      onPick: (glyph, item) => {
        remember(item);
        const box = textareaRef.current;
        if (!box) return;
        const { value, caret } = insertAt(box.value, box.selectionStart, box.selectionEnd, glyph);
        // On the element first, so the caret can follow before React re-renders the same value.
        box.value = value;
        box.setSelectionRange(caret, caret);
        onChangeRef.current(value);
        box.focus();
      },
      onClose: (reason) => {
        setOpen(false);
        // A pick focuses the message itself; an outside click leaves focus where it went.
        if (reason === "quiet" || reason === "pick" || reason === "outside") return;
        focusBox();
      },
    });
    pickerRef.current = picker;
    const box = textareaRef.current;
    const shortcodes =
      box &&
      mountEmojiShortcodes(box, {
        load: loadEmojiData,
        host,
        styles: false,
        tone: () => tone,
        onInsert: (value, item) => {
          remember(item);
          onChangeRef.current(value);
        },
      });
    shortcodesRef.current = shortcodes;
    return () => {
      picker.close("quiet");
      picker.destroy();
      if (pickerRef.current === picker) pickerRef.current = null;
      shortcodes?.destroy();
      if (shortcodesRef.current === shortcodes) shortcodesRef.current = null;
    };
  }, [textareaRef]);

  useEffect(() => {
    if (visible) return;
    pickerRef.current?.close("quiet");
    shortcodesRef.current?.close();
  }, [visible]);

  const button = (
    <button
      ref={buttonRef}
      type="button"
      className={className}
      aria-label="Add emoji"
      title="Add emoji"
      aria-haspopup="dialog"
      aria-expanded={open}
      disabled={disabled}
      onClick={() => {
        const picker = pickerRef.current;
        if (!picker) return;
        if (picker.isOpen()) picker.close("quiet");
        else {
          picker.open();
          setOpen(picker.isOpen());
        }
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !pickerRef.current?.isOpen()) return;
        e.preventDefault();
        e.stopPropagation();
        // Native listeners above the app's root (an agent's Interrupt) don't hear it either.
        e.nativeEvent.stopPropagation();
        pickerRef.current.close();
      }}
    >
      <Smile aria-hidden />
    </button>
  );
  return { hostRef, button };
}
