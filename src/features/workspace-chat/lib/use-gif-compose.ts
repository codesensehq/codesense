// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from "react";
import { TILE_XS_BELOW_PX } from "@/shared/tiling/size-class";
import type { DraftGif } from "@/features/inbox/components/inbox-view-context";
import type { InboxTeam } from "@/tauri/commands";
import {
  mountGifPicker,
  mountGifStage,
  type GifPicker,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/gif-picker.js";
// The kit's picker and stage styles, mounted with styles:false; `.wc-compose` maps their tokens.
import "../../../../src-tauri/src/http/routes/dashboard_kit/chat.css";
import { nativeGifAdapter, type GifAdapterFactory } from "./gif-act";

/** The kit's popover (chat.css `.cs-gif.gp`): its height and its gap above the composer. */
const GIF_POPOVER_PX = 292;
const GIF_POPOVER_GAP_PX = 4;
/** The room the popover needs above the composer. A chat that leaves less above its composer
 *  (a short chat, a staged GIF, a long draft, the error row) gets the picker as a sheet over the
 *  whole chat, as one under `TILE_XS_BELOW_PX` wide does. */
export const GIF_POPOVER_ROOM_PX = GIF_POPOVER_PX + GIF_POPOVER_GAP_PX;

/** The keyboard-focusable controls inside `root`, in order. */
const focusables = (root: Element) =>
  [
    ...root.querySelectorAll<HTMLElement>(
      'button, input, textarea, select, a[href], [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((el) => !el.matches(":disabled") && !el.closest("[hidden]"));

export const stopEscape = (e: React.KeyboardEvent) => {
  e.preventDefault();
  e.stopPropagation();
  // Native listeners above the app's root (an agent's Interrupt) don't hear it either.
  e.nativeEvent.stopPropagation();
};

export interface GifComposeOptions {
  /** The staged GIF and its setter (the host's draft, or the composer's own state). */
  media: DraftGif | null;
  setMedia: (media: DraftGif | null) => void;
  /** The room's team, which every GIF search and send uses. Null: no picker. */
  gifTeam?: InboxTeam | null;
  /** The picker's `act` and consent for a team; the native one by default. */
  gifAdapter?: GifAdapterFactory;
  /** False while the host is hidden: an open picker closes, and a staged GIF stays. */
  visible?: boolean;
  /** True while the picker is open or a GIF is staged, so the host holds the room's team. */
  onLockChange?: (locked: boolean) => void;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The chat the picker opens in, whose size decides popover or sheet: the story chat's `.wc`
   *  by default. It gets `data-gif-sheet` while the picker is a sheet, and `--cs-gif-room`, the
   *  height above the composer. */
  room?: (root: HTMLElement) => HTMLElement | null;
  /** What in the composer an open sheet makes inert, with the rest of the chat. */
  field?: string;
}

const storyChat = (root: HTMLElement) => root.closest<HTMLElement>(".wc");

/**
 * The GIF picker and staged GIF a chat composer shares (`gif-picker.js`, the Inbox pane's): the
 * picker as a popover above the composer, or as a sheet over the whole chat when the chat is too
 * short or narrow for it, and the pick staged with its alt text until it is sent or removed.
 */
export function useGifCompose<Root extends HTMLElement = HTMLFormElement>({
  media,
  setMedia,
  gifTeam = null,
  gifAdapter = nativeGifAdapter,
  visible = true,
  onLockChange,
  textareaRef,
  room = storyChat,
  field = ".wc-compose__field",
}: GifComposeOptions) {
  const formRef = useRef<Root>(null);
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

  // The chat's own size, not a tile's size class: the overlay sizes itself, and a body outside
  // the tiling has no size context.
  // The composer's own height counts too: the popover opens above it.
  useEffect(() => {
    const formEl = formRef.current;
    const wc = formEl && room(formEl);
    if (!formEl || !wc || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const above = wc.clientHeight - formEl.offsetHeight;
      wc.style.setProperty("--cs-gif-room", `${above}px`);
      const narrow = wc.clientWidth < TILE_XS_BELOW_PX;
      const sheet = narrow || above < GIF_POPOVER_ROOM_PX;
      setForm((f) => (f.narrow === narrow && f.sheet === sheet ? f : { narrow, sheet }));
    });
    observer.observe(wc);
    observer.observe(formEl);
    return () => {
      observer.disconnect();
      wc.style.removeProperty("--cs-gif-room");
    };
  }, [room]);
  useEffect(() => {
    const wc = formRef.current && room(formRef.current);
    if (!wc || !form.sheet) return;
    wc.setAttribute("data-gif-sheet", "");
    return () => wc.removeAttribute("data-gif-sheet");
  }, [form.sheet, room]);

  // An open sheet covers the chat: what it hides is inert (the thread, the field and the foot
  // note), and it is modal, so Tab stays in it. Set and cleared at once, not after a render, so
  // a close's focus return reaches the textarea. What was marked is held, so the clear needs no
  // ref: on unmount the form's is already gone.
  const sheetModal = useRef<{ inert: Element[]; dialog: Element | null } | null>(null);
  const setSheetModal = useCallback(
    (on: boolean) => {
      const held = sheetModal.current;
      if (!on) {
        if (!held) return;
        sheetModal.current = null;
        for (const el of held.inert) el.removeAttribute("inert");
        held.dialog?.removeAttribute("aria-modal");
        return;
      }
      const formEl = formRef.current;
      const wc = formEl && room(formEl);
      if (held || !formEl || !wc) return;
      const inert = [
        ...[...wc.children].filter((el) => el !== formEl),
        ...formEl.querySelectorAll(field),
      ];
      for (const el of inert) el.setAttribute("inert", "");
      const dialog = anchorRef.current?.querySelector(".cs-gif.gp") ?? null;
      dialog?.setAttribute("aria-modal", "true");
      sheetModal.current = { inert, dialog };
    },
    [room, field],
  );
  useEffect(() => setSheetModal(form.sheet && pickerOpen), [form.sheet, pickerOpen, setSheetModal]);
  useEffect(() => () => setSheetModal(false), [setSheetModal]);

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
        setSheetModal(false);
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
  }, [teamOrg, teamName, gifAdapter, setSheetModal, textareaRef]);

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
  }, [stageKey, textareaRef]);

  const staged = media !== null;
  useEffect(() => onLockChange?.(pickerOpen || staged), [onLockChange, pickerOpen, staged]);

  const altOk = !media || media.alt.trim().length > 0;

  /** In the sheet, Tab wraps inside the picker. */
  const onAnchorKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Tab" || !sheetModal.current) return;
    const dialog = anchorRef.current?.querySelector(".cs-gif.gp");
    const items = dialog ? focusables(dialog) : [];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  const toggle = () => {
    const picker = pickerRef.current;
    if (!picker) return;
    if (picker.isOpen()) quietClose.current = true;
    picker.toggle();
    setPickerOpen(picker.isOpen());
  };
  const onButtonKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || !pickerRef.current?.isOpen()) return;
    stopEscape(e);
    pickerRef.current.close();
  };

  return {
    formRef,
    gifButtonRef,
    anchorRef,
    stageHostRef,
    pickerOpen,
    altFocused,
    setAltFocused,
    form,
    staged,
    altOk,
    onAnchorKeyDown,
    toggle,
    onButtonKeyDown,
  };
}
