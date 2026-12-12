// SPDX-License-Identifier: MIT
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { AGENT_STATUS_WORDS } from "@/shared/lib/agent-status-config";
import { MessageSquare, SquareTerminal } from "lucide-react";

import { InfoTip } from "@/components/ui/tooltip";
import type { CliNeedsKind } from "@/features/viewer/lib/session-status-signals";

export type ChatCliMode = "chat" | "cli";

/** From this measured pane width the segments carry words. */
export const SWITCH_LABELS_FROM_PX = 480;
/** From this measured pane width the key hint shows too. */
export const SWITCH_HINT_FROM_PX = 640;
/** The held-line count stops here ("999+"). */
const HELD_CAP = 999;

/** "214 new", or "999+ new" past the cap. */
export function heldLabel(lines: number): string {
  return `${lines > HELD_CAP ? `${HELD_CAP}+` : lines} new`;
}

const MODES: readonly ChatCliMode[] = ["chat", "cli"];

export interface ChatCliSwitchProps {
  tabId: string;
  /** What the tab shows now: its chat covering the terminal, or the CLI. */
  mode: ChatCliMode;
  /** The person chose `next`: by pointer (the caller moves focus into it) or by arrow key (focus
   *  stays on the switch). */
  onChange: (next: ChatCliMode, how: "pointer" | "keyboard") => void;
  /** The pane's measured width in px: words from 480, the key hint from 640. */
  width: number;
  /** Messages to this tab not yet read: a count on the Chat segment. */
  unread: number;
  /** What the unread count is made of, for the tooltip ("2 messages · 1 in group chat"). */
  unreadDetail?: string;
  /** Party chat messages not yet read, set where the switch counts them apart (a tile's tab
   *  bar): a rounded-square count beside Chat's, which then counts the direct messages only. */
  party?: number;
  /** Lines of output the CLI held back while the chat covered it. */
  heldLines: number;
  /** What the CLI is waiting on (a permission prompt, a startup screen, a question). */
  needs: CliNeedsKind | null;
  /** The key that flips the tab, as displayed ("⌘I"). */
  shortcut: string;
  /** A CLI started by hand that the chat covers once it is Ready: its name ("Claude"). While
   *  the CLI shows, the Chat segment carries a dashed ring and says so, and choosing the CLI
   *  segment again calls `onChange("cli")` to keep the tab there. */
  pendingCover?: string | null;
  /** Icons only at every width, each segment titled with its name and the key ("Chat, ⌘I"):
   *  the switch in a tile's tab bar. */
  iconOnly?: boolean;
  /** Why the person can't choose now: the switch shows the view but takes no choice, and each
   *  segment's tip ends with the reason. */
  disabledReason?: string | null;
}

/**
 * The tab caption's Chat | CLI switch: an ARIA radio group. While the chat covers the tab the
 * CLI segment says what it is holding ("214 new", or a dot on icons only) and, when it needs the
 * person, turns to the needs tone (the waiting word, or a ring on icons only).
 */
export function ChatCliSwitch({
  tabId,
  mode,
  onChange,
  width,
  unread,
  unreadDetail,
  party = 0,
  heldLines,
  needs,
  shortcut,
  pendingCover = null,
  iconOnly = false,
  disabledReason = null,
}: ChatCliSwitchProps) {
  const pendingId = `chat-cli-switch-${tabId}-pending`;
  const refs = useRef<Partial<Record<ChatCliMode, HTMLButtonElement | null>>>({});
  // An arrow key moves the selection and keeps focus on the switch, on the segment that is now
  // selected once the new mode has rendered.
  const focusNext = useRef<ChatCliMode | null>(null);
  useLayoutEffect(() => {
    if (focusNext.current !== mode) return;
    focusNext.current = null;
    refs.current[mode]?.focus();
  }, [mode]);
  const labels = !iconOnly && width >= SWITCH_LABELS_FROM_PX;
  const hint = !iconOnly && width >= SWITCH_HINT_FROM_PX && shortcut !== "";
  // What the CLI holds shows only while the chat covers it.
  const covered = mode === "chat";
  const flagged = covered && needs !== null;
  const held = covered && !flagged && heldLines > 0 ? heldLines : 0;

  const pending = mode === "cli" && !!pendingCover;
  const choose = (next: ChatCliMode, how: "pointer" | "keyboard") => {
    // Before the chat first covers a CLI started by hand, choosing the CLI it already shows is
    // the person's choice to stay there: the caller records it, and the chat never covers.
    if (next === mode && !(pending && next === "cli")) return;
    focusNext.current = how === "keyboard" && next !== mode ? next : null;
    onChange(next, how);
  };
  const onArrow = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = MODES.indexOf(mode);
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? MODES[(at + 1) % MODES.length]
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? MODES[(at + MODES.length - 1) % MODES.length]
          : e.key === "Home"
            ? MODES[0]
            : e.key === "End"
              ? MODES[MODES.length - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    choose(next, "keyboard");
  };

  const partyWords = party > 0 ? `${party} in Party chat` : "";
  const chatName = ["Chat", unread > 0 ? `${unread} unread` : "", partyWords]
    .filter(Boolean)
    .join(", ");
  const cliName = flagged
    ? "CLI, input needed"
    : held > 0
      ? `CLI, ${held} new ${held === 1 ? "line" : "lines"}`
      : "CLI";
  const keys = shortcut ? ` (${shortcut})` : "";
  const pendingWords = `Chat covers this tab when ${pendingCover} is Ready.`;
  // Choosing the CLI it shows is how the person keeps the chat from covering it.
  const stayWords = `Stay on the CLI: the chat won't cover it when ${pendingCover} is Ready.`;
  const titled = (name: string) => (shortcut ? `${name}, ${shortcut}` : name);
  const chatTipBase = iconOnly
    ? pending
      ? `${titled("Chat")}. ${pendingWords}`
      : titled("Chat")
    : mode === "chat"
      ? "Chat"
      : pending
        ? pendingWords
        : `Show chat${keys}`;
  const cliTipBase = iconOnly
    ? flagged
      ? `${titled("CLI")}. The CLI needs your input.`
      : held > 0
        ? `${titled("CLI")}. ${held} new ${held === 1 ? "line" : "lines"}.`
        : pending
          ? `${titled("CLI")}. ${stayWords}`
          : titled("CLI")
    : flagged
      ? `The CLI needs your input. Show CLI${keys}`
      : held > 0
        ? `Show CLI${keys}. ${held} new ${held === 1 ? "line" : "lines"}. Rendering is paused while the chat shows; nothing is lost.`
        : pending
          ? stayWords
          : mode === "cli"
            ? "CLI"
            : `Show CLI${keys}`;
  const reasoned = (tip: string) => (disabledReason ? `${tip}. ${disabledReason}` : tip);
  const chatTip = reasoned(partyWords ? `${chatTipBase}. ${partyWords}` : chatTipBase);
  const cliTip = reasoned(cliTipBase);

  return (
    <div
      role="radiogroup"
      aria-label="Chat or CLI"
      aria-disabled={disabledReason ? true : undefined}
      className="ibx-sw"
      data-labels={labels ? "true" : undefined}
      data-icon-only={iconOnly ? "true" : undefined}
      // The chat that appears under it must not take the focus an arrow key keeps here.
      data-keeps-focus=""
      data-testid={`chat-cli-switch-${tabId}`}
    >
      {/* Icons only, each segment's title is its tip. */}
      <InfoTip
        label={
          iconOnly
            ? undefined
            : unread > 0 && unreadDetail
              ? `${chatTip}. ${unreadDetail}`
              : chatTip
        }
        side="bottom"
      >
        <button
          type="button"
          role="radio"
          ref={(el) => {
            refs.current.chat = el;
          }}
          aria-checked={mode === "chat"}
          aria-label={chatName}
          title={
            iconOnly
              ? unread > 0 && unreadDetail
                ? `${chatTip}. ${unreadDetail}`
                : chatTip
              : undefined
          }
          tabIndex={mode === "chat" ? 0 : -1}
          disabled={!!disabledReason}
          data-testid={`chat-cli-switch-${tabId}-chat`}
          data-pending={pending ? "true" : undefined}
          aria-describedby={pending ? pendingId : undefined}
          className="ibx-sw-seg"
          onClick={() => choose("chat", "pointer")}
          onKeyDown={onArrow}
        >
          <MessageSquare size={14} strokeWidth={1.75} aria-hidden />
          {labels && <span>Chat</span>}
          {unread > 0 && (
            <span className="ibx-sw-count" aria-hidden="true">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
          {party > 0 && (
            <span className="ibx-sw-party" data-party-count="" aria-hidden="true">
              {party > 99 ? "99+" : party}
            </span>
          )}
          {hint && mode === "cli" && <kbd className="ibx-sw-kbd">{shortcut}</kbd>}
        </button>
      </InfoTip>
      <InfoTip label={iconOnly ? undefined : cliTip} side="bottom">
        <button
          type="button"
          role="radio"
          ref={(el) => {
            refs.current.cli = el;
          }}
          aria-checked={mode === "cli"}
          aria-label={cliName}
          title={iconOnly ? cliTip : undefined}
          tabIndex={mode === "cli" ? 0 : -1}
          disabled={!!disabledReason}
          data-testid={`chat-cli-switch-${tabId}-cli`}
          data-needs={flagged ? "true" : undefined}
          className="ibx-sw-seg"
          onClick={() => choose("cli", "pointer")}
          onKeyDown={onArrow}
        >
          <SquareTerminal size={14} strokeWidth={1.75} aria-hidden />
          {labels && <span>CLI</span>}
          {labels && flagged && <span className="ibx-sw-more">{AGENT_STATUS_WORDS.paused}</span>}
          {labels && held > 0 && <span className="ibx-sw-more">{heldLabel(held)}</span>}
          {!labels && held > 0 && <span className="ibx-sw-dot" data-held-dot aria-hidden="true" />}
          {hint && mode === "chat" && <kbd className="ibx-sw-kbd">{shortcut}</kbd>}
        </button>
      </InfoTip>
      {pending && (
        <span id={pendingId} className="sr-only">
          {pendingWords}
        </span>
      )}
    </div>
  );
}

export type ChatCliFlipProps = Omit<ChatCliSwitchProps, "width" | "iconOnly" | "party">;

/**
 * A tile bar's Chat | CLI flip: one icon, the view the tab is not showing, in one place whichever
 * view shows, so it never moves as the person switches. In the chat it is the CLI's icon, with
 * a dot for the lines it held and the needs ring when the CLI waits on the person; in the CLI it
 * is the chat's, with its unread count. Its test id names the view it goes to, as the switch's
 * segments do.
 */
export function ChatCliFlip({
  tabId,
  mode,
  onChange,
  unread,
  unreadDetail,
  heldLines,
  needs,
  shortcut,
  pendingCover = null,
  disabledReason = null,
}: ChatCliFlipProps) {
  const to: ChatCliMode = mode === "chat" ? "cli" : "chat";
  const flagged = mode === "chat" && needs !== null;
  const held = mode === "chat" && !flagged && heldLines > 0 ? heldLines : 0;
  const pending = mode === "cli" && !!pendingCover;
  const name =
    to === "chat"
      ? ["Show chat", unread > 0 ? `${unread} unread` : ""].filter(Boolean).join(", ")
      : flagged
        ? "Show CLI, input needed"
        : held > 0
          ? `Show CLI, ${held} new ${held === 1 ? "line" : "lines"}`
          : "Show CLI";
  const keyed = shortcut ? `${name} (${shortcut})` : name;
  const detail =
    to === "chat" && unread > 0 && unreadDetail
      ? `. ${unreadDetail}`
      : pending
        ? `. Chat covers this tab when ${pendingCover} is Ready.`
        : "";
  const title = `${keyed}${detail}${disabledReason ? `. ${disabledReason}` : ""}`;
  const Icon = to === "chat" ? MessageSquare : SquareTerminal;
  return (
    <div
      className="ibx-sw"
      data-icon-only="true"
      data-view={mode}
      data-keeps-focus=""
      data-testid={`chat-cli-flip-${tabId}`}
    >
      <button
        type="button"
        aria-label={name}
        title={title}
        disabled={!!disabledReason}
        data-testid={`chat-cli-switch-${tabId}-${to}`}
        data-needs={flagged ? "true" : undefined}
        data-pending={pending ? "true" : undefined}
        className="ibx-sw-seg"
        onClick={() => onChange(to, "pointer")}
      >
        <Icon size={14} strokeWidth={1.75} aria-hidden />
        {to === "chat" && unread > 0 && (
          <span className="ibx-sw-count" aria-hidden="true">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
        {held > 0 && <span className="ibx-sw-dot" data-held-dot aria-hidden="true" />}
      </button>
    </div>
  );
}
