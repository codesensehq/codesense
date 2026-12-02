// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from "react";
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
import { stopEscape, type ChatSheet } from "./use-gif-compose";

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

/** The kit's cell and the picker's padding and scrollbar (chat.css `.cs-emoji.ep`), and the
 *  columns a popover is drawn with at most. */
const CELL_PX = 36;
const CHROME_PX = 40;
const MAX_COLS = 8;
/** The columns that fit `width`: a narrow chat gets fewer, never a clipped one. */
const emojiColumns = (width: number, chrome = CHROME_PX) =>
  Math.max(1, Math.min(MAX_COLS, Math.floor((width - chrome) / CELL_PX)));
/** The width an open sheet's grid gives its cells: inside its padding and scrollbar. */
function sheetCells(root: HTMLElement): number | null {
  const grid = root.querySelector<HTMLElement>(".ep-grid");
  if (!grid) return null;
  const pad = getComputedStyle(grid);
  return grid.clientWidth - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight);
}

/**
 * The composers' emoji button and the kit's All emoji picker (`emoji-picker.js`, the Inbox
 * pane's), mounted in `hostRef` above the composer, with as many columns as the host's width
 * takes, or the sheet's while it is one. A pick goes in at the textarea's caret (over a selection) and focus goes back to it;
 * Esc in the picker, or on the button while it is open, closes it there too, and stops, so
 * nothing above the composer hears it. In the chat's sheet (`sheet`, the GIF hook's) the picker
 * is modal, as the GIF sheet is. The host renders the button (`EmojiButton`) with `buttonRef`.
 * The textarea also gets the kit's `:` shortcode list (`emoji-shortcodes.js`) in the same
 * host, sharing Recent and tone.
 */
export function useEmojiCompose({
  textareaRef,
  onChange,
  visible = true,
  sheet,
}: {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The draft with the pick in it. */
  onChange: (value: string) => void;
  /** False while the host is hidden: an open picker closes. */
  visible?: boolean;
  /** The chat's sheet, from `useGifCompose`. */
  sheet?: ChatSheet;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<EmojiPicker | null>(null);
  const shortcodesRef = useRef<EmojiShortcodes | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  });
  const [open, setOpen] = useState(false);
  // The sheet's hold while the picker is open in it; released before focus goes back, since the
  // textarea is among what it makes inert.
  const release = useRef<(() => void) | null>(null);
  const releaseSheet = useCallback(() => {
    release.current?.();
    release.current = null;
  }, []);
  // The columns fit the host, whose width a popover's follows; a sheet's width is the chat's, so
  // an open sheet fits its own.
  const sheetOn = useRef(false);
  const fitColumns = useCallback(() => {
    const picker = pickerRef.current;
    const host = hostRef.current;
    if (!picker || !host) return;
    const cells = sheetOn.current && picker.isOpen() ? sheetCells(picker.root) : null;
    picker.setColumns(cells === null ? emojiColumns(host.clientWidth) : emojiColumns(cells, 0));
  }, []);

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
        releaseSheet();
        setOpen(false);
        // A pick focuses the message itself; an outside click leaves focus where it went.
        if (reason === "quiet" || reason === "pick" || reason === "outside") return;
        focusBox();
      },
    });
    pickerRef.current = picker;
    fitColumns();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fitColumns);
    observer?.observe(host);
    observer?.observe(picker.root);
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
      observer?.disconnect();
      picker.close("quiet");
      picker.destroy();
      if (pickerRef.current === picker) pickerRef.current = null;
      shortcodes?.destroy();
      if (shortcodesRef.current === shortcodes) shortcodesRef.current = null;
    };
  }, [textareaRef, releaseSheet, fitColumns]);

  useEffect(() => {
    if (visible) return;
    pickerRef.current?.close("quiet");
    shortcodesRef.current?.close();
  }, [visible]);

  useEffect(() => {
    sheetOn.current = !!sheet?.on;
    fitColumns();
  }, [open, sheet?.on, fitColumns]);
  useEffect(() => {
    if (!open || !sheet?.on) return;
    release.current = sheet.hold(pickerRef.current?.root ?? null);
    return releaseSheet;
  }, [open, sheet, releaseSheet]);

  const toggle = () => {
    const picker = pickerRef.current;
    if (!picker) return;
    if (picker.isOpen()) picker.close("quiet");
    else {
      picker.open();
      setOpen(picker.isOpen());
    }
  };
  const onButtonKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || !pickerRef.current?.isOpen()) return;
    stopEscape(e);
    pickerRef.current.close();
  };
  /** In the sheet, Tab wraps inside the picker. */
  const onHostKeyDown = (e: React.KeyboardEvent) => {
    if (release.current) sheet?.wrapTab(e, pickerRef.current?.root);
  };
  return { hostRef, buttonRef, open, toggle, onButtonKeyDown, onHostKeyDown };
}
