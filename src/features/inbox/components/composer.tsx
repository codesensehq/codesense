// SPDX-License-Identifier: MIT
import { useRoleConfigs, useRoleConfigsStore } from "@/shared/hooks/use-role-configs";
import { InboxRole } from "./inbox-role";
import { selectedIndexById } from "@/shared/lib/picker-selection";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ArrowUp, ChevronDown, Loader2, Send, Square } from "lucide-react";
import { toast } from "sonner";

import { sendFromInbox, teamFor } from "../actions";
import { sendAgentChat } from "../send-agent-chat";
import {
  HUMAN,
  isRoleKey,
  labelOf,
  machineLabel,
  participant,
  replyKeyFor,
  routingHint,
  sameTeam,
  sendCheck,
  stateLabel,
  type Participant,
} from "../model";
import { Avatar, Ico, isComposing } from "./primitives";
import {
  DraftStore,
  inboxDrafts,
  takeReplyRequest,
  type DraftGif,
  type InboxDraft,
  useInboxView,
  type ReplyRequest,
} from "./inbox-view-context";
import type { ConversationMessage } from "../api";
import type { InboxTeam } from "@/tauri/commands";
import { IMAGE_LIMIT, useStagedImages } from "@/shared/hooks/use-staged-images";
import { useComposerFileDrop } from "@/shared/hooks/use-composer-file-drop";
import { useAgentChatState } from "./agent-chat-state";
import { formatKeystrokeDisplay, hasMod } from "@/shared/lib/shortcuts/keystroke";
import { nativeGifAdapter, type GifAdapterFactory } from "@/features/workspace-chat/lib/gif-act";
import {
  GIF_OTHER_TEAM,
  sameGif,
  stopEscape,
  toHumanMedia,
  useGifCompose,
} from "@/features/workspace-chat/lib/use-gif-compose";
import {
  AttachButton,
  ComposeTip,
  EmojiButton,
  GifIcon,
} from "@/features/workspace-chat/components/compose-buttons";
import {
  StagedImageChip,
  type StagedFile,
} from "@/features/workspace-chat/components/staged-image-chip";
import { useEmojiCompose } from "@/features/workspace-chat/lib/use-emoji-compose";

/** A session's line in the mention list: its state, then where it runs when that is known. */
export function sessionMentionDetail(p: Participant): string {
  return [p.state === "exited" ? "ended" : stateLabel(p.state), machineLabel(p)]
    .filter(Boolean)
    .join(" · ");
}

/**
 * The composer every lens shares: a To picker (@sessions with state and machine, #roles with
 * their holder or queue note, @you) above the message box, with a line saying what happens to
 * the message once sent. It always sends as the human.
 *
 * `defaultTo` follows the selection; an explicit pick (or a Reply action, via `request`) wins
 * until the selection (`scope`, else `defaultTo`) changes. A live refresh that moves
 * `defaultTo` within the same selection never re-aims an explicit pick. Given a `scope` (a
 * thread), the draft belongs to it: switching threads keeps each one's draft and never carries
 * text written for one party over to another. Without one the draft simply stays in the box.
 */
export function Composer({
  defaultTo,
  scope,
  request,
  onSent,
  quick = false,
  compact = false,
  gifAdapter = nativeGifAdapter,
}: {
  defaultTo: string | null;
  /** What is selected (a thread key); defaults to `defaultTo`. */
  scope?: string | null;
  /** A Reply action: aim at `key` and take focus. `nonce` makes repeats count. */
  request?: ReplyRequest | null;
  /** Called with the recipient once a message has gone out. */
  onSent?: (to: string) => void;
  /**
   * The inbox chat's composer: the recipient is fixed (no To picker), Enter sends and
   * Shift+Enter starts a new line, and a send that fails says so under the box.
   */
  quick?: boolean;
  /** A quick composer on a small or short pane: one row, without the route and key hints
   *  (the placeholder names the recipient). A failure still says so under the box. */
  compact?: boolean;
  /** The GIF picker's `act` and consent for a team (the quick composer's); the native one by
   *  default. */
  gifAdapter?: GifAdapterFactory;
}) {
  const view = useInboxView();
  const { dir, roles } = view;
  // An agent tile's chat: Interrupt while a turn runs, and the Waiting line.
  const agentState = useAgentChatState();
  const selection = scope === undefined ? defaultTo : scope;
  // Each thread (`scope`) keeps its own draft, with the recipient it was written for (an
  // explicit pick or Reply, and the message it answers); an unscoped composer keeps one box. A
  // view with a `drafts` namespace keeps them past the composer itself, so closing the inbox
  // (or the rollup) and opening it again finds what was being written, still aimed where it was.
  const localDrafts = useRef(new DraftStore());
  const drafts = view.drafts ? inboxDrafts(view.drafts) : localDrafts.current;
  const draftKey = scope === undefined ? UNSCOPED : scope;
  const [picked, setPicked] = useState<Pick | null>(() => pickOf(drafts.get(draftKey), selection));
  const [text, setText] = useState(() => drafts.get(draftKey)?.text ?? "");
  // The quick composer's staged GIF, kept with the draft.
  const [media, setMedia] = useState<DraftGif | null>(() => drafts.get(draftKey)?.media ?? null);
  // Images dropped, pasted or chosen with "+", staged for the next send (up to 8, a chip
  // each; they and a GIF replace each other), or the name of a file refused because it isn't
  // an image. Not kept with the draft: a token is single-use and expires.
  const stagedImages = useStagedImages();
  const { images } = stagedImages;
  const clearImages = stagedImages.clear;
  const [refused, setRefused] = useState<string | null>(null);
  const [stageNote, setStageNote] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  // The draft whose send is on its way, and the draft whose last send failed (and why; cleared
  // by the next edit or send). Each shows only on its own draft: a thread switched to meanwhile
  // is neither read-only nor marked as failed.
  const [sendingFor, setSendingFor] = useState<{ scope: string | null } | null>(null);
  // A failure the backend refused (`retryable` false) is not offered again as it stands.
  const [failure, setFailure] = useState<{
    scope: string | null;
    why: string;
    retryable: boolean;
  } | null>(null);
  // An Enter on an empty quick box: a brief "write a message first" in place of the hint.
  const [emptyNudge, setEmptyNudge] = useState(false);
  useEffect(() => {
    if (!emptyNudge) return;
    const timer = window.setTimeout(() => setEmptyNudge(false), EMPTY_NUDGE_MS);
    return () => window.clearTimeout(timer);
  }, [emptyNudge]);
  const sendingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [draftScope, setDraftScope] = useState(draftKey);
  if (draftScope !== draftKey) {
    keepDraft(
      drafts,
      draftScope,
      text,
      picked && picked.base === draftScope ? picked : null,
      media,
    );
    setDraftScope(draftKey);
    const saved = drafts.get(draftKey);
    setText(saved?.text ?? "");
    setPicked(pickOf(saved, selection));
    setMedia(saved?.media ?? null);
    clearImages();
    setRefused(null);
    setStageNote(null);
  }
  const sending = sendingFor !== null && sendingFor.scope === draftKey;
  const failedNow = failure !== null && failure.scope === draftKey ? failure : null;
  const failed = failedNow?.why ?? null;
  /** Clear `key`'s failure (another draft's stays). */
  const clearFailure = (key: string | null) =>
    setFailure((f) => (f !== null && f.scope === key ? null : f));
  const boxRef = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  // The chat's emoji button, in the box before Send; a pick edits the draft as typing does.
  // The box re-grows from the swapped-in draft's own height.
  useEffect(() => {
    const box = boxRef.current;
    if (box) {
      box.style.height = "";
      if (box.value) growMessageBox(box);
    }
  }, [draftScope]);
  const toRef = useRef<HTMLButtonElement>(null);
  // Which draft the box shows now, for a send that resolves after a thread switch.
  const shownScope = useRef(draftKey);
  shownScope.current = draftKey;
  const current = picked && picked.base === selection ? picked : null;
  const to = current ? current.to : defaultTo;
  const recipientTeam =
    current?.inReplyTo?.team ??
    current?.team ??
    (to
      ? teamFor(
          to,
          view.messages,
          (isRoleKey(to) ? roles.find((r) => r.role === to.slice(1))?.team : null) ??
            view.fallbackTeam,
        )
      : null);
  // The latest box and pick, for a send that settles after either moved.
  const textRef = useRef(text);
  textRef.current = text;
  const mediaRef = useRef(media);
  mediaRef.current = media;
  const currentRef = useRef(current);
  currentRef.current = current;
  // The kept draft follows the box and its recipient.
  useEffect(() => {
    keepDraft(drafts, draftKey, text, current, media);
  }, [drafts, draftKey, text, current, media]);
  // A send from a composer that has since gone failed: its text comes back here, into an
  // empty box (never over what is being written now).
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  useEffect(
    () =>
      drafts.subscribe((key) => {
        const back = drafts.get(key);
        if (key !== draftKeyRef.current || !back || textRef.current || mediaRef.current) return;
        setText(back.text);
        setPicked(pickOf(back, selectionRef.current));
        setMedia(back.media ?? null);
      }),
    [drafts],
  );

  // A Reply is honoured once, even by a composer it mounts (a Reply that opens the thread).
  useEffect(() => {
    if (!takeReplyRequest(request)) return;
    // A Reply to a session that ended goes to the role it held, when it held one.
    const key = replyKeyFor(request.key, dir, view.messages, view.roleScope);
    setPicked({ base: selection, to: key, inReplyTo: request.inReplyTo ?? null });
    boxRef.current?.focus();
  }, [request, selection, dir, view.messages, view.roleScope]);

  const hint = routingHint(to, dir, roles);
  const check = sendCheck(to, dir, view.messages, view.roleScope);
  const ended = check.kind === "ended" ? check : null;
  // ■ takes Send's place while a turn runs; Enter still sends what is written.
  const interrupt = quick && !ended ? (agentState?.interrupt ?? null) : null;
  const target = to ? (isRoleKey(to) ? to : `@${labelOf(dir, to)}`) : null;
  // The quick composer takes one GIF, searched and sent in the recipient's team; a #role queue
  // takes none.
  const gifTeam = quick && to && !isRoleKey(to) && !ended ? recipientTeam : null;
  const gif = useGifCompose<HTMLDivElement>({
    media,
    setMedia,
    gifTeam,
    gifAdapter,
    textareaRef: boxRef,
    room: threadPane,
    field: ".ibx-box",
  });
  // The chat's emoji button, in the box before Send; a pick edits the draft as typing does.
  const emoji = useEmojiCompose({
    textareaRef: boxRef,
    onChange: (value) => {
      setText(value);
      clearFailure(draftKey);
      setEmptyNudge(false);
      if (boxRef.current) growMessageBox(boxRef.current);
    },
    sheet: gif.sheet,
  });
  useEffect(() => {
    if (!media) return;
    if (to && isRoleKey(to)) {
      setMedia(null);
      toast("GIFs can't go to a role queue");
    } else if (recipientTeam && !sameTeam(recipientTeam, media.team)) {
      // A GIF is sent only under the team its search used.
      setMedia(null);
      toast(GIF_OTHER_TEAM);
    }
  }, [media, to, recipientTeam]);
  // A GIF stays alone: a staged GIF replaces the staged images and a refused file.
  useEffect(() => {
    if (media) {
      clearImages();
      setRefused(null);
      setStageNote(null);
    }
  }, [media, clearImages]);
  const hasImages = images.length > 0;
  useEffect(() => {
    if (hasImages && to && isRoleKey(to)) {
      clearImages();
      toast("Images can't go to a role queue");
    }
  }, [hasImages, to, clearImages]);
  const dropEnabled = useRef(false);
  dropEnabled.current = !!to && !ended && !sending && !(to && isRoleKey(to));
  const fileDrop = useComposerFileDrop({
    targetRef: gif.formRef,
    enabledRef: dropEnabled,
    onStaged: (next, note) => {
      setMedia(null);
      setRefused(null);
      setStageNote(stagedImages.add(next) ? note : IMAGE_LIMIT);
      boxRef.current?.focus();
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

  /** Tells the view a sent message's id once stored, when the view asks. */
  const storedTo = (team: InboxTeam | null) =>
    view.onStored && team ? (id: number) => view.onStored?.(team, id) : undefined;

  /** Send `text` to `to` as a pending row of the chat thread: the box is cleared and free at once.
   *  A failure stays on the row, with its text and a Retry that sends it again under its id. */
  const sendPending = (to: string, thread: string) => {
    const sent = text;
    const sentPick = current;
    clearFailure(draftKey);
    setEmptyNudge(false);
    if (drafts.get(draftKey)?.text === sent) drafts.delete(draftKey);
    setText("");
    setPicked((p) => (p && p === sentPick && p.inReplyTo ? { ...p, inReplyTo: null } : p));
    if (boxRef.current) boxRef.current.style.height = "";
    sendAgentChat({
      threadKey: thread,
      to,
      text: sent,
      messages: view.messages,
      fallbackTeam: view.fallbackTeam,
      team: recipientTeam,
      inReplyTo: sentPick?.inReplyTo ?? null,
      onStored: storedTo(recipientTeam ?? view.fallbackTeam),
    });
    onSent?.(to);
  };

  const send = async () => {
    // Nothing to send: the chat says so instead of doing nothing.
    if (refused) return;
    if (quick && !text.trim() && !media && !hasImages && to && !ended && !sendingRef.current) {
      setEmptyNudge(true);
      return;
    }
    // The chat's text: it shows in the thread at once, pending, and goes behind the box, so
    // the next message can be written while this one lands.
    if (
      quick &&
      scope != null &&
      !media &&
      !hasImages &&
      to &&
      !ended &&
      text.trim() &&
      !isRoleKey(to)
    ) {
      sendPending(to, scope);
      return;
    }
    // A ref, not the `sending` state: two ⌘↵ before a re-render must not both send.
    if (!to || ended || (!text.trim() && !media && !hasImages) || sendingRef.current) return;
    sendingRef.current = true;
    const sentScope = draftKey;
    setSendingFor({ scope: sentScope });
    clearFailure(sentScope);
    setEmptyNudge(false);
    let why = "";
    // A send that settles with no reason given never reached the backend's answer.
    let retryable = true;
    const sent = text;
    const sentPick = current;
    const sentMedia = media;
    const sentGif = media ? toHumanMedia(media) : null;
    const sentImages = images;
    // Out of the kept drafts while it is on its way: a surface closed and reopened meanwhile
    // must not offer it again. The box keeps it until the send lands.
    drafts.inFlight.set(sentScope, sent);
    if (drafts.get(sentScope)?.text === sent) drafts.delete(sentScope);
    let ok = false;
    try {
      ok = await sendFromInbox({
        to,
        text: sent,
        messages: view.messages,
        fallbackTeam: view.fallbackTeam,
        team: recipientTeam,
        inReplyTo: current?.inReplyTo ?? null,
        media: sentGif,
        imageTokens: sentImages.map((image) => image.token),
        onStored: storedTo(recipientTeam ?? view.fallbackTeam),
        // The chat says why under the box; elsewhere the toast does.
        onFailed: quick
          ? (reason, canRetry) => {
              why = reason;
              retryable = canRetry !== false;
            }
          : undefined,
      });
    } finally {
      sendingRef.current = false;
      if (drafts.inFlight.get(sentScope) === sent) drafts.inFlight.delete(sentScope);
      if (mounted.current) setSendingFor(null);
    }
    if (!ok) {
      if (mounted.current)
        setFailure({
          scope: sentScope,
          why: why.replace(/[\s.]+$/, "") || "it did not go out",
          retryable,
        });
      // Not sent: the draft is kept again, as it now stands (or as it was, once closed, handed
      // to a composer showing that thread now).
      if (mounted.current && shownScope.current === sentScope)
        keepDraft(drafts, sentScope, textRef.current, currentRef.current, mediaRef.current);
      else if (!drafts.has(sentScope)) {
        keepDraft(drafts, sentScope, sent, sentPick, sentMedia);
        drafts.announce(sentScope);
      }
      return;
    }
    // Clear only what was sent: text typed meanwhile (or another thread's draft) stays, and
    // no longer answers the message this send answered, even when the surface has closed.
    const kept = drafts.get(sentScope);
    // The GIF by what it is: a description edited while it was on its way went with it.
    if (kept?.text === sent && sameGif(kept.media, sentMedia)) drafts.delete(sentScope);
    else if (kept?.inReplyTo && kept.inReplyTo === sentPick?.inReplyTo)
      drafts.set(sentScope, { ...kept, inReplyTo: null });
    if (!mounted.current) return;
    if (shownScope.current === sentScope) {
      setText((t) => (t === sent ? "" : t));
      setMedia((m) => (sameGif(m, sentMedia) ? null : m));
      stagedImages.removeSent(sentImages);
      setStageNote(null);
    }
    // A reply answers once; the next message in the thread is not another reply to it. Only
    // the pick this send used: a Reply made elsewhere while it was in flight keeps its target.
    setPicked((p) => (p && p === sentPick && p.inReplyTo ? { ...p, inReplyTo: null } : p));
    if (boxRef.current) boxRef.current.style.height = "";
    onSent?.(to);
  };

  // The chat says where a message goes in its own words; an offline or role recipient keeps
  // the routing line, which says what happens to it, unless the chat already says the machine
  // is offline. An ended recipient's note stands above the box instead.
  const quickHint = ended
    ? ""
    : to &&
        !isRoleKey(to) &&
        (check.kind === "ok" || (check.kind === "offline" && view.offlineNoted))
      ? `To ${labelOf(dir, to)}'s inbox · you stay on your tab`
      : hint.text;
  const endedNote = ended ? (
    <span className="ibx-tohint ended" data-testid="ibx-ended">
      {/* Only the reason is announced; the buttons beside it are controls, not news. */}
      <span role="status">{ended.reason}</span>
      {/* Not in the chat: it has no recipient picker, and role mail is not shown there. It
          offers the role's own inbox instead, when it can open one. */}
      {ended.role && quick && view.openRoleInbox && (
        <button
          type="button"
          className="ibx-link"
          data-testid="ibx-open-role-inbox"
          onClick={() => view.openRoleInbox?.(`#${ended.role}`)}
        >
          Open #{ended.role}'s inbox
        </button>
      )}
      {ended.role && !quick && (
        <button
          type="button"
          className="ibx-chip role"
          onClick={() => {
            setPicked({
              base: selection,
              to: `#${ended.role}`,
              inReplyTo: current?.inReplyTo ?? null,
            });
            boxRef.current?.focus();
          }}
        >
          Send to #{ended.role} instead
        </button>
      )}
    </span>
  ) : null;

  return (
    <div
      ref={gif.formRef}
      className={quick ? (compact ? "ibx-comp quick compact" : "ibx-comp quick") : "ibx-comp"}
      data-testid="ibx-composer"
    >
      {gifTeam && (
        <div ref={gif.anchorRef} className="ibx-gif-anchor" onKeyDown={gif.onAnchorKeyDown} />
      )}
      {quick && (
        <div ref={emoji.hostRef} className="ibx-emoji-anchor" onKeyDown={emoji.onHostKeyDown} />
      )}
      {quick ? (
        endedNote
      ) : (
        <div className="ibx-to">
          <span>To</span>
          <button
            type="button"
            className="ibx-tobtn"
            ref={toRef}
            aria-haspopup="listbox"
            aria-expanded={picking}
            aria-label={target ? `To ${target}, change recipient` : "Pick a recipient"}
            title={target ?? undefined}
            data-testid="ibx-to"
            onClick={() => setPicking((p) => !p)}
          >
            {to ? (
              <>
                <Avatar k={to} dir={dir} team={recipientTeam} sm />
                <span className="k">
                  {to && isRoleKey(to) ? (
                    <InboxRole role={to.slice(1)} team={recipientTeam} nameOnly />
                  ) : (
                    target
                  )}
                </span>
              </>
            ) : (
              <span className="k" style={{ color: "var(--ibx-mfg)" }}>
                pick…
              </span>
            )}
            <Ico icon={ChevronDown} sm />
          </button>
          {endedNote ?? (
            <span
              className={hint.role ? "ibx-tohint role" : "ibx-tohint"}
              data-testid="ibx-route-hint"
            >
              {hint.text}
            </span>
          )}
          {picking && (
            <RecipientPicker
              onPick={(key, team) => {
                setPicked({ base: selection, to: key, team });
                setPicking(false);
                requestAnimationFrame(() => boxRef.current?.focus());
              }}
              onClose={() => {
                setPicking(false);
                toRef.current?.focus();
              }}
            />
          )}
        </div>
      )}
      {quick && agentState?.waiting && (
        <div className="ibx-comp-wait" role="status" data-testid="agent-chat-waiting">
          {agentState.waiting}
        </div>
      )}
      {quick && media && (
        <div
          ref={gif.stageHostRef}
          className="ibx-gif-stage"
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            stopEscape(e);
            boxRef.current?.focus();
          }}
        />
      )}
      {chips.length > 0 && (
        <div className="ibx-gif-stage cs-staged-images" data-testid="ibx-image-stage">
          {chips.map((chip) => (
            <StagedImageChip
              key={chip.kind === "image" ? chip.image.token : "refused"}
              staged={chip}
              testId="ibx-image"
              onRemove={() => {
                if (chip.kind === "image") stagedImages.remove(chip.image.token);
                else setRefused(null);
                setStageNote(null);
                boxRef.current?.focus();
              }}
            />
          ))}
        </div>
      )}
      <div className="ibx-box" data-drop-over={fileDrop.isDragOver || undefined}>
        {to && !isRoleKey(to) && !ended && (
          <AttachButton
            className="ibx-gif-btn ibx-attach-btn"
            disabled={sending}
            onFile={fileDrop.attach}
          />
        )}
        <textarea
          ref={boxRef}
          // The person's own composer: an agent may type here only when the person is chatting
          // with it (the engine's confirm policy), never a background agent.
          data-cs-confirm="composer"
          rows={1}
          value={text}
          aria-label="Message"
          placeholder={
            quick && to
              ? `Message ${labelOf(dir, to)}`
              : target
                ? `Message ${target}`
                : "Write a message"
          }
          readOnly={quick && sending}
          aria-describedby={quick ? hintId : undefined}
          onChange={(e) => {
            setText(e.target.value);
            clearFailure(draftKey);
            setEmptyNudge(false);
            growMessageBox(e.currentTarget);
          }}
          onPaste={fileDrop.onPaste}
          onKeyDown={(e) => {
            if (isComposing(e)) return;
            if (quick && e.key === "Enter" && e.altKey && !hasMod(e)) {
              // ⌥↵ is a new line in the chat, as ⇧↵ is (the webview would not insert one). Not
              // while the box is read-only, sending; an edit clears a failure or nudge as typing does.
              e.preventDefault();
              if (sending) return;
              insertNewline(e.currentTarget, setText);
              clearFailure(draftKey);
              setEmptyNudge(false);
            } else if (e.key === "Enter" && (hasMod(e) || (quick && !e.shiftKey))) {
              e.preventDefault();
              void send();
            } else if (e.key === "Escape" && interrupt) {
              // While a turn runs in an agent tile, Esc interrupts it, as the CLI's own key does.
              e.preventDefault();
              e.stopPropagation();
              interrupt();
            } else if (e.key === "Escape") {
              // Leave the box, keep the draft: focus returns to what the composer answers.
              e.preventDefault();
              leaveComposer(e.currentTarget, toRef.current);
            }
          }}
        />
        {gifTeam && (
          <span className="ibx-tools">
            <ComposeTip label={gif.staged ? "Replace GIF" : "Add a GIF"}>
              <button
                ref={gif.gifButtonRef}
                type="button"
                className="ibx-gif-btn"
                aria-label={gif.staged ? "Replace GIF" : "Add a GIF"}
                aria-haspopup="dialog"
                aria-expanded={gif.pickerOpen}
                disabled={sending}
                data-testid="ibx-gif"
                onClick={gif.toggle}
                onKeyDown={gif.onButtonKeyDown}
              >
                <GifIcon />
              </button>
            </ComposeTip>
          </span>
        )}
        {quick && (
          <EmojiButton
            ref={emoji.buttonRef}
            className="ibx-gif-btn ibx-emoji-btn"
            open={emoji.open}
            disabled={sending}
            onClick={emoji.toggle}
            onKeyDown={emoji.onButtonKeyDown}
          />
        )}
        {quick && interrupt ? (
          <button
            type="button"
            className="ibx-send quick stop"
            aria-label="Interrupt, Esc"
            aria-keyshortcuts="Escape"
            title="Interrupt (Esc)"
            data-testid="ibx-interrupt"
            onClick={interrupt}
          >
            <Square size={9} fill="currentColor" aria-hidden />
          </button>
        ) : quick ? (
          <button
            type="button"
            className="ibx-send quick"
            aria-label={sending ? "Sending" : "Send"}
            aria-busy={sending || undefined}
            // Kept enabled on an empty box: a click says to write a message first.
            disabled={!to || !!ended || sending || !!refused}
            title={ended?.reason ?? `Send (${formatKeystrokeDisplay("Enter")})`}
            onClick={() => void send()}
          >
            <Ico icon={sending ? Loader2 : ArrowUp} sm />
          </button>
        ) : (
          <button
            type="button"
            className="ibx-send"
            disabled={!to || !!ended || sending || !!refused}
            title={ended?.reason}
            onClick={() => void send()}
          >
            <Ico icon={Send} sm />
            Send <kbd>{formatKeystrokeDisplay("CmdOrCtrl+Enter")}</kbd>
          </button>
        )}
      </div>
      {stageNote && (
        <div className="ibx-comp-foot">
          <span className="ibx-comp-err" role="status" data-testid="ibx-image-note">
            {stageNote}
          </span>
        </div>
      )}
      {quick && (
        <div className="ibx-comp-foot" id={hintId}>
          {failed !== null && (
            <span className="ibx-comp-err" role="alert" data-testid="ibx-send-failed">
              Not sent: {failed}. Your message is still here
              {failedNow?.retryable
                ? `; press ${formatKeystrokeDisplay("Enter")} to try again.`
                : "."}
            </span>
          )}
          {emptyNudge && failed === null && (
            <span className="ibx-comp-err" role="status" data-testid="ibx-send-empty">
              Write a message first
            </span>
          )}
          {/* Kept beside a failure: where the message was going is part of why it did not. */}
          {quickHint && !emptyNudge && !compact && (
            <span className="ibx-tohint" data-testid="ibx-route-hint" title={quickHint}>
              {quickHint}
            </span>
          )}
          {!compact && (
            <span className="ibx-comp-keys" aria-hidden>
              <kbd>{formatKeystrokeDisplay("Enter")}</kbd> send{" "}
              <kbd>{formatKeystrokeDisplay("Shift+Enter")}</kbd> new line
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** An explicit recipient for the selection `base`: a pick from the To list, or a Reply. */
interface Pick {
  base: string | null;
  to: string;
  inReplyTo?: ConversationMessage | null;
  team?: ConversationMessage["team"] | null;
}

/** The quick composer's GIF picker opens over the thread above it: a sheet that stops at the
 *  composer when the thread is short. */
const threadPane = (root: HTMLElement) => root.parentElement;

/** How long the chat's "write a message first" shows after an Enter on an empty box. */
const EMPTY_NUDGE_MS = 2000;

/** The kept key of an unscoped composer's one box. */
const UNSCOPED = "\u0000unscoped";

/** Record `text` (and its explicit recipient and staged GIF) as `key`'s draft; an emptied box
 *  leaves none. */
function keepDraft(
  drafts: DraftStore,
  key: string | null,
  text: string,
  pick: Pick | null,
  media: DraftGif | null = null,
) {
  // A text on its way is not a draft: kept, a surface reopened meanwhile would offer it again.
  if ((text || media) && drafts.inFlight.get(key) !== text)
    drafts.set(key, {
      text,
      to: pick?.to ?? null,
      inReplyTo: pick?.inReplyTo ?? null,
      team: pick?.team,
      ...(media ? { media } : {}),
    });
  else drafts.delete(key);
}

/** A kept draft's explicit recipient, for the selection it comes back under. */
function pickOf(saved: InboxDraft | undefined, base: string | null): Pick | null {
  return saved?.to
    ? { base, to: saved.to, inReplyTo: saved.inReplyTo ?? null, team: saved.team }
    : null;
}

/** Put a line break at the box's caret (over any selection), the caret after it. */
function insertNewline(box: HTMLTextAreaElement, setText: (text: string) => void) {
  const { selectionStart: start, selectionEnd: end, value } = box;
  const next = `${value.slice(0, start)}\n${value.slice(end)}`;
  // Set on the element first, so the caret can follow before React re-renders the same value.
  box.value = next;
  box.setSelectionRange(start + 1, start + 1);
  setText(next);
  growMessageBox(box);
}

/**
 * Grow the message box with its text, up to its CSS max-height. Its row holds its height while
 * the box is measured: measuring lays the box out at one line for that moment, and the thread
 * above, given the room, would have its scroll clamped up by the box's height and stay there,
 * off its newest message, once the box grew back.
 */
export function growMessageBox(el: HTMLTextAreaElement) {
  const row = el.parentElement;
  const held = row?.style.minHeight ?? "";
  if (row) row.style.minHeight = `${row.offsetHeight}px`;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
  if (row) row.style.minHeight = held;
}

/**
 * Escape out of the message box: back to the open row (the conversation the composer answers)
 * when there is one, else to the To picker (else the messages), so a keyboard user never lands on the page body.
 */
function leaveComposer(box: HTMLTextAreaElement, fallback: HTMLElement | null) {
  const root = box.closest(".ibx");
  const back = root?.querySelector<HTMLElement>(
    '[data-ibx-nav][aria-current="true"], .ibx-arrow.sel, .ibx-lrow.sel',
  );
  // With no To picker (the inbox chat), the conversation above the box.
  const target =
    back?.closest<HTMLElement>(".ibx-log") ??
    back ??
    fallback ??
    root?.querySelector<HTMLElement>(".ibx-msgs");
  if (target) target.focus();
  else box.blur();
}

function RecipientPicker({
  onPick,
  onClose,
}: {
  onPick: (key: string, team?: ConversationMessage["team"] | null) => void;
  onClose: () => void;
}) {
  const { dir, roles, targets, fallbackTeam, messages } = useInboxView();
  const byTeam = useRoleConfigsStore((s) => s.byTeam);
  useRoleConfigs(fallbackTeam ? `${fallbackTeam.org}:${fallbackTeam.team}` : undefined);
  const [query, setQuery] = useState("");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = ref.current;
      if (
        el &&
        !el.contains(e.target as Node) &&
        !(e.target as Element).closest?.("[data-testid='ibx-to']")
      )
        onClose();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [onClose]);

  const q = query.replace(/^[@#]/, "").toLowerCase();
  const sessions = useMemo(
    () =>
      [...dir.values()].filter(
        // The human may write to any session, the one whose inbox this is included.
        (p: Participant) => p.kind === "session" && p.state !== "unknown",
      ),
    [dir],
  );
  const matches = (s: string) => !q || s.toLowerCase().includes(q);
  const roleOpt = (r: {
    role: string;
    holder: string | null;
    holderCount?: number;
    team?: ConversationMessage["team"] | null;
  }) => {
    const team = teamFor(`#${r.role}`, messages, r.team ?? fallbackTeam);
    const choices = team ? (byTeam[`${team.org}:${team.team}`] ?? []) : [];
    return {
      key: `#${r.role}`,
      team,
      label: `${choices.find((c) => c.id === r.role)?.name ?? r.role} #${r.role}`,
      detail:
        r.holderCount === 0
          ? "no holders · queued"
          : r.holderCount !== undefined
            ? `${r.holderCount} holder${r.holderCount === 1 ? "" : "s"}`
            : r.holder
              ? "1 holder"
              : "no holders · queued",
      group: "Roles: queued until an agent claims it",
    };
  };
  const sessionOpt = (p: Participant) => ({
    key: p.key,
    team: undefined,
    label: `@${p.name}`,
    // A session id names one launch: an ended one never reads its mail again.
    detail: sessionMentionDetail(p),
    group: "Sessions",
    ended: p.state === "exited",
  });
  // A scoped view (a saved agent) offers only its own sessions and its role queue.
  const scoped = targets
    ? targets.map((k) =>
        isRoleKey(k)
          ? {
              ...roleOpt(
                roles.find((r) => `#${r.role}` === k) ?? { role: k.slice(1), holder: null },
              ),
              group: "Its role inbox",
            }
          : { ...sessionOpt(participant(dir, k)), group: "Its sessions" },
      )
    : null;
  const opts: {
    key: string;
    label: string;
    detail: string;
    group: string;
    ended?: boolean;
    team?: ConversationMessage["team"] | null;
  }[] = (
    scoped ?? [
      ...sessions.map(sessionOpt),
      ...roles.map(roleOpt),
      { key: HUMAN, label: `@${labelOf(dir, HUMAN)}`, detail: "human", group: "People" },
    ]
  )
    // A leading # or @ narrows to roles or to people, so ↵ picks the kind that was typed.
    .filter((o) => !query.startsWith("#") || isRoleKey(o.key))
    .filter((o) => !query.startsWith("@") || !isRoleKey(o.key))
    .filter((o) => matches(`${o.label} ${o.detail}`));
  const at = selectedIndexById(opts, selectedKey, (o) => o.key);
  useEffect(() => {
    document.getElementById(`${listId}-${at}`)?.scrollIntoView?.({ block: "nearest" });
  }, [at, listId]);

  return (
    <div className="ibx-pick" ref={ref} data-testid="ibx-picker">
      <input
        autoFocus
        placeholder="@session or #role"
        aria-label="Find recipient"
        value={query}
        role="combobox"
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={opts[at] ? `${listId}-${at}` : undefined}
        onChange={(e) => {
          setQuery(e.target.value);
          setSelectedKey(null);
        }}
        onKeyDown={(e) => {
          if (isComposing(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            const next = (at + step + opts.length) % Math.max(1, opts.length);
            setSelectedKey(opts[next]?.key ?? null);
          } else if (e.key === "Enter" && opts[at]) {
            e.preventDefault();
            onPick(opts[at].key, opts[at].team);
          }
        }}
      />
      <div id={listId} role="listbox" aria-label="Recipients">
        {opts.map((o, i) => {
          const head = i === 0 || opts[i - 1]!.group !== o.group ? o.group : null;
          return (
            <div key={o.key} role="presentation">
              {head && (
                <div className="g" role="presentation">
                  {head}
                </div>
              )}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                className={["opt", i === at ? "hi" : "", o.ended ? "ended" : ""]
                  .filter(Boolean)
                  .join(" ")}
                title={`${o.label} · ${o.detail}`}
                onPointerMove={() => setSelectedKey(o.key)}
                onClick={() => onPick(o.key, o.team)}
              >
                {isRoleKey(o.key) ? null : <Avatar k={o.key} dir={dir} sm />}
                <span className="k">
                  {isRoleKey(o.key) ? (
                    <>
                      <InboxRole role={o.key.slice(1)} team={o.team} />
                      <span className="ml-1 text-xs text-muted-foreground">#{o.key.slice(1)}</span>
                    </>
                  ) : (
                    o.label
                  )}
                </span>
                <span className="d">{o.detail}</span>
              </div>
            </div>
          );
        })}
      </div>
      {opts.length === 0 && <div className="g">Nobody matches “{query}”</div>}
    </div>
  );
}
