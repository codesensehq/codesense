// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { SmilePlus } from "lucide-react";

import {
  createReactions,
  fillStrip,
  reactionBar,
  reactionChips,
  stripEntry,
  syncStrip,
  type RawReaction,
  type Reactions,
  type ReactionEntry,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/reactions.js";
import { mountEmojiPicker } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-picker.js";
import { toTuples } from "../../workspace-chat/lib/emoji-prefs";
import { useEmojiPrefs } from "../../workspace-chat/lib/emoji-prefs";
import { loadEmojiData } from "../../workspace-chat/lib/use-emoji-compose";

const ME = "human";

/**
 * The reaction chips under a message and the control that adds one, for every React chat row
 * (agent chat and party chat). It draws nothing itself: the strip, the chips and the toggle are
 * the kit's `reactions.js` (the Inbox pane's), and "All emoji" is the kit's picker, with the
 * pane's Recent and tone. `onReact` makes the bridge call and rejects when it was refused.
 */
export function MessageReactions(props: ReactionsProps) {
  // A long thread draws one of these per message, so a message nobody reacted to costs a button:
  // the strip, the chips and the prefs mount with the first reaction or the first click.
  const [asked, setAsked] = useState(false);
  // Nobody reacts to their own message: with no reaction on it there is nothing to draw.
  if (props.own && !props.reactions?.length) return null;
  if (!asked && !props.reactions?.length && !props.own) {
    return (
      <div className="ibx-rx" data-testid="message-reactions">
        <button
          type="button"
          className="ibx-rx-add"
          aria-label={`React to ${props.whose}`}
          aria-expanded={false}
          title="React"
          onClick={() => setAsked(true)}
        >
          <SmilePlus size={14} aria-hidden />
        </button>
      </div>
    );
  }
  return <ReactionsLive {...props} startOpen={asked} />;
}

type ReactionsProps = {
  messageKey: string | number;
  reactions: readonly RawReaction[] | undefined;
  /** A reactor's name, for the chips' labels. */
  label?: (reactor: string) => string;
  /** "your message", "Builder's message": what the strip and the live line name. */
  whose: string;
  /** The viewer sent this message: reactions on it can be taken back, never added. */
  own?: boolean;
  onReact: (emoji: string, remove: boolean) => Promise<unknown>;
};

/** Whether the person (who makes every reaction in these chats) sent the message. */
export const isOwnMessage = (from: string | null | undefined): boolean => from === ME;

/**
 * Whether a click on a reaction may go through. On a message the viewer sent, only a reaction
 * they already made (an existing one, to remove it); anywhere else, any.
 */
export function canToggleReaction(own: boolean | undefined, mine: boolean): boolean {
  return !own || mine;
}

function ReactionsLive({
  messageKey,
  reactions,
  label = (reactor) => reactor,
  whose,
  own,
  onReact,
  startOpen,
}: ReactionsProps & { startOpen: boolean }) {
  const prefs = useEmojiPrefs();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [open, setOpen] = useState(startOpen);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [live, setLive] = useState("");
  const latest = useRef({ reactions, onReact, prefs, whose });
  latest.current = { reactions, onReact, prefs, whose };
  const reacts = useRef<Reactions | null>(null);
  reacts.current ??= createReactions({
    me: ME,
    react: (_key, emoji, remove) => latest.current.onReact(emoji, remove),
    onChange: redraw,
    announce: setLive,
    remember: ([e, name, toneable]: ReactionEntry) =>
      latest.current.prefs.remember({ e, name, toneable }),
  });
  const kit = reacts.current;
  const chipsRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const key = String(messageKey);
  const list = reactions as RawReaction[] | undefined;
  const toggle = (emoji: string, entry?: ReactionEntry) =>
    void kit.toggle(key, latest.current.reactions as RawReaction[] | undefined, emoji, {
      entry,
      whose: latest.current.whose,
    });

  // A list that arrives after a save already holds it.
  useEffect(() => {
    kit.settle(kit.mark(), new Set([key]));
    redraw();
  }, [reactions, key, kit]);

  useLayoutEffect(() => {
    const host = chipsRef.current;
    if (!host) return;
    const chips = reactionChips(kit.groups(key, list), { key, label, me: ME });
    host.replaceChildren(...(chips ? [chips] : []));
  });

  const mine = kit.mine(key, list);
  useLayoutEffect(() => {
    const host = stripRef.current;
    if (!open || !host) return;
    const recents = toTuples(prefs.recents()) as ReactionEntry[];
    const bar = reactionBar({ label: whose, key, recents });
    fillStrip(bar, { recents, more: true });
    syncStrip(bar, { mine, tone: prefs.tone(), pickerOpen });
    bar.dataset.open = "true";
    host.replaceChildren(bar);
  });

  useEffect(() => {
    const host = pickerRef.current;
    if (!pickerOpen || !host) return;
    const picker = mountEmojiPicker(host, {
      load: loadEmojiData,
      anchor: () => addRef.current,
      styles: false,
      recents: () => latest.current.prefs.recents(),
      tone: () => latest.current.prefs.tone(),
      onTone: (tone) => latest.current.prefs.setTone(tone),
      hint: (glyph) =>
        glyph !== null && mine.has(glyph)
          ? { key: "removes", note: "You reacted with this", pressed: true }
          : { key: "reacts", pressed: false },
      onPick: (glyph, item) => {
        setPickerOpen(false);
        setOpen(false);
        toggle(glyph, [item.e, item.name, item.toneable]);
      },
      onClose: () => setPickerOpen(false),
    });
    picker.open();
    return () => picker.destroy();
    // The picker is mounted once per opening; `mine` is read by its hint when it draws.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickerOpen]);

  const failed = kit.failure(key, list);
  return (
    <div className="ibx-rx" data-testid="message-reactions">
      <div
        ref={chipsRef}
        className="ibx-rx-chips"
        onClick={(e) => {
          const chip = (e.target as HTMLElement).closest<HTMLElement>(".rx-chip");
          if (chip?.dataset.e && canToggleReaction(own, chip.classList.contains("mine")))
            toggle(chip.dataset.e);
        }}
      />
      {!own && (
        <>
          <button
            ref={addRef}
            type="button"
            className="ibx-rx-add"
            aria-label={`React to ${whose}`}
            aria-expanded={open}
            // The click that mounted this was on its stand-in: focus carries over.
            autoFocus={startOpen}
            title="React"
            onClick={() => {
              setOpen((o) => !o);
              setPickerOpen(false);
            }}
          >
            <SmilePlus size={14} aria-hidden />
          </button>
          {open && (
            <div
              ref={stripRef}
              className="ibx-rx-strip"
              onClick={(e) => {
                const button = (e.target as HTMLElement).closest<HTMLElement>("button");
                if (!button) return;
                if (button.classList.contains("more")) setPickerOpen((o) => !o);
                else if (button.dataset.e) {
                  setOpen(false);
                  toggle(button.textContent || button.dataset.e, stripEntry(button));
                }
              }}
              onKeyDown={(e) => e.key === "Escape" && (setOpen(false), addRef.current?.focus())}
            />
          )}
          <div ref={pickerRef} className="ibx-rx-pick" />
        </>
      )}
      {failed && (
        <span className="ibx-rx-err" role="alert">
          <b>Couldn&rsquo;t save {failed.emoji}.</b>{" "}
          <button
            type="button"
            className="ibx-link"
            onClick={() => kit.retry(key, list, failed.emoji, { whose })}
          >
            Retry
          </button>
        </span>
      )}
      <span className="ibx-sr" role="status" aria-live="polite">
        {live}
      </span>
    </div>
  );
}
