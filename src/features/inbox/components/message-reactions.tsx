// SPDX-License-Identifier: MIT
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { SmilePlus } from "lucide-react";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

import {
  createReactions,
  fillStrip,
  reactionBar,
  stripEntry,
  syncStrip,
  type RawReaction,
  type Reactions,
  type ReactionEntry,
} from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/reactions.js";
import { mountEmojiPicker } from "../../../../src-tauri/src/http/routes/dashboard_kit/chat/emoji-picker.js";
import { tapbackCorner, tapbackCount, tapbackLabel, tapbackNames } from "../lib/tapback";
import { toTuples } from "../../workspace-chat/lib/emoji-prefs";
import { useEmojiPrefs } from "../../workspace-chat/lib/emoji-prefs";
import { loadEmojiData } from "../../workspace-chat/lib/use-emoji-compose";

const ME = "human";

/**
 * A message's reactions as tapbacks, and the control that adds one, for every React chat row
 * (agent chat, workspace chat and party chat). It draws over the message's bubble, so it goes
 * inside the bubble's positioned box: each tapback is a small round bubble on the bubble's top
 * outer corner (top-left on your own messages, top-right on everyone else's), and a click lists
 * who reacted. The add button sits in that same corner, and the strip and "All emoji" open in one
 * popover attached to it: "All emoji" grows the popover in place, and the popover flips above the
 * button near the bottom of the window. The grouping, the strip and the toggle are the kit's
 * `reactions.js` (the Inbox pane's), and "All emoji" is the kit's picker, with the pane's Recent
 * and tone. `onReact` makes the bridge call and rejects when it was refused.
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
  const rootRef = useRef<HTMLDivElement>(null);
  const [who, setWho] = useState<string | null>(null);
  // The popover's content mounts in a portal after this row commits: its hosts are state, so the
  // effects that fill them run once they exist.
  const [stripHost, setStripHost] = useState<HTMLDivElement | null>(null);
  const [pickerHost, setPickerHost] = useState<HTMLDivElement | null>(null);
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

  const groups = kit.groups(key, list);
  const whoGroup = groups.find((g) => g.emoji === who);
  const closeWho = (refocus: boolean) => {
    setWho(null);
    if (refocus)
      rootRef.current?.querySelector<HTMLElement>(".ibx-tapback[aria-expanded='true']")?.focus();
  };
  // The list of who reacted closes on a press anywhere else.
  useEffect(() => {
    if (who === null) return;
    const away = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setWho(null);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [who]);
  // A reaction taken back closes its own list.
  useEffect(() => {
    if (who !== null && !whoGroup) setWho(null);
  }, [who, whoGroup]);

  const mine = kit.mine(key, list);
  useLayoutEffect(() => {
    const host = stripHost;
    if (!open || !host) return;
    const recents = toTuples(prefs.recents()) as ReactionEntry[];
    const bar = reactionBar({ label: whose, key, recents });
    fillStrip(bar, { recents, more: true });
    syncStrip(bar, { mine, tone: prefs.tone(), pickerOpen });
    bar.dataset.open = "true";
    host.replaceChildren(bar);
  });

  useEffect(() => {
    const host = pickerHost;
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
  }, [pickerOpen, pickerHost]);

  const failed = kit.failure(key, list);
  return (
    <div
      ref={rootRef}
      className="ibx-rx"
      data-testid="message-reactions"
      data-corner={tapbackCorner(own)}
    >
      {groups.length > 0 && (
        <div className="ibx-tapbacks" role="group" aria-label="Reactions">
          {groups.map((g) => {
            const count = tapbackCount(g);
            return (
              <button
                key={g.emoji}
                type="button"
                className={`ibx-tapback${g.mine ? " mine" : ""}${g.pending ? " pending" : ""}${g.failed ? " failed" : ""}`}
                data-e={g.emoji}
                aria-label={tapbackLabel(g, label, ME)}
                aria-haspopup="true"
                aria-expanded={who === g.emoji}
                onClick={() => setWho((w) => (w === g.emoji ? null : g.emoji))}
              >
                <span className="ibx-tapback-e" aria-hidden>
                  {g.emoji}
                </span>
                {count !== null && (
                  <span className="ibx-tapback-n" data-testid="tapback-count">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {whoGroup && (
        <div
          className="ibx-tapback-who"
          role="group"
          aria-label={`Reacted ${whoGroup.emoji}`}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), closeWho(true))}
        >
          <ul>
            {tapbackNames(whoGroup, label, ME).map((name, i) => (
              <li key={`${name}-${i}`}>{name}</li>
            ))}
          </ul>
          {canToggleReaction(own, whoGroup.mine) && (
            <button
              type="button"
              className="ibx-tapback-toggle"
              autoFocus
              onClick={() => {
                const emoji = whoGroup.emoji;
                closeWho(false);
                toggle(emoji);
              }}
            >
              {whoGroup.mine ? "Remove your reaction" : `React ${whoGroup.emoji} too`}
            </button>
          )}
        </div>
      )}
      {!own && (
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setPickerOpen(false);
          }}
        >
          <PopoverTrigger asChild>
            <button
              ref={addRef}
              type="button"
              className="ibx-rx-add"
              aria-label={`React to ${whose}`}
              // The click that mounted this was on its stand-in: focus carries over.
              autoFocus={startOpen}
              title="React"
            >
              <SmilePlus size={14} aria-hidden />
            </button>
          </PopoverTrigger>
          <PopoverContent
            className="ibx-rx-pop w-auto gap-1.5 p-1.5"
            data-testid="reaction-popover"
            side="bottom"
            align={tapbackCorner(own) === "top-left" ? "end" : "start"}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <div
              ref={setStripHost}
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
            />
            {pickerOpen && <div ref={setPickerHost} className="ibx-rx-pick" />}
          </PopoverContent>
        </Popover>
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
