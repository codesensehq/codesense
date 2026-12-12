// SPDX-License-Identifier: MIT
import { useTheme } from "next-themes";
import { DEFAULT_APP_THEME, themeTokens } from "@/themes";
import { contrastRatio } from "@/shared/lib/color-contrast";
import { useViewerStore } from "@/shared/stores/viewer-store";
import type { CSSProperties } from "react";
import type { AgentFace } from "../lib/agent-list-view";
import type { StatusMarkKind } from "@/shared/lib/status-mark";
import { useTerminalThemeConfig } from "@/themes/use-terminal-theme";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import {
  AgentAsk,
  AgentHeadFace,
  AgentHeadStatus,
  PopupViewSwitch,
  usePopupViewKey,
  type AgentViewProps,
} from "@/features/viewer/components/agents-popup-head";
import { AGENT_POPUP_SIZE } from "@/features/viewer/components/agents-popover";
import { QuickViewFrame } from "@/features/viewer/components/quick-view-frame";
import { useHostedPeek, type QuickViewAgent } from "@/features/viewer/lib/quick-view-store";
import { AgentLiveTerminal } from "@/features/viewer/components/agent-live-terminal";
import {
  terminalManager,
  type TerminalDisplayReference,
  type TerminalManager,
} from "@/shared/terminal/terminal-manager";
import { TERMINAL_POPUP_ATTR } from "@/shared/lib/focus-utils";
import { useTerminalDragDrop } from "@/shared/hooks/use-terminal-drag-drop";
import { getEffectiveTerminalFontPx } from "@/shared/lib/font-sizes";
import {
  useTerminalFontSize,
  useTerminalFontSizePx,
} from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import { formatMetaOnlyDisplay } from "@/shared/lib/shortcuts/keystroke";

export interface QuickSendProps {
  /** The agent as the quick view's target: its team and handle. */
  agent: QuickViewAgent;
  /** The agent's name, for the header and the terminal's label. */
  name: string;
  face?: AgentFace;
  mark?: StatusMarkKind;
  /** The status word the row shows. */
  statusWord: string;
  nativeSubagents?: number;
  /** The workspace the agent works in, when it has one. */
  workspace: string | null;
  /** The question the agent is waiting on, shown as status text (no answer buttons). */
  ask?: string | null;
  /** The agent's live terminal, or null when it has none (it is not running in a tab). */
  sessionId: string | null;
  /** The machine it runs on, when that machine is offline: the reason it has no live terminal. */
  offlineMachine?: string | null;
  /** The row it was opened from: the popup sits beside it, its arrow pointing at it. */
  anchor: HTMLElement;
  /** Just switched here from its other view (Chat | CLI): it shows in place, no entrance. */
  switched?: boolean;
  /** Close it. `restoreFocus` is true for Escape, ⌘W and the close button, false for a press
   *  outside, another peek replacing it, or the tab opening in the CLI. */
  onClose: (restoreFocus: boolean) => void;
  /** Show the agent in its CLI tab (the tab-visible state's link). */
  onShowInCli: () => void;
  /** The popover's Chat | CLI switch (this is its CLI); absent, the popup shows no switch. */
  view?: AgentViewProps["view"];
  /** What sits under the header: the facts line and the agent's question. */
  details?: ReactNode;
  /** Tests pass their own manager. */
  manager?: TerminalManager;
}

/** Typing into the agent's terminal: Escape belongs to the CLI, not the popup. */
const inTerminal = (dialog: HTMLElement) =>
  !!dialog.querySelector(".ag-quick-send-terminal")?.contains(document.activeElement);

/**
 * The quick view: the agent's live CLI, typed into from its row, without switching the CLI
 * tab. When the agent's terminal is not on screen (no shown tile or grid cell holds it, or the
 * CLI column is hidden) it is borrowed here (the same display the tab uses, given back on
 * close); when it is on screen the popup links to it instead. Escape on the popup's own
 * controls or ⌘W anywhere in it closes it. Its bottom-right corner resizes it, and the size is
 * remembered.
 */
export function QuickSendPopover({
  agent,
  name,
  face,
  mark,
  statusWord,
  nativeSubagents = 0,
  workspace,
  ask,
  sessionId,
  offlineMachine = null,
  anchor,
  switched = false,
  onClose,
  onShowInCli,
  view,
  details,
  manager = terminalManager,
}: QuickSendProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // The one thing the quick view shows while open; a file peek or another agent's replaces it.
  useHostedPeek(agent, () => onClose(false));
  usePopupViewKey(dialogRef, view);
  const [terminalFocused, setTerminalFocused] = useState(false);
  const fontSize = useTerminalFontSize();
  const fontSizePx = useTerminalFontSizePx();
  const themeName = useTerminalThemeConfig();
  const appTheme = useViewerStore((s) => s.settings.appTheme) ?? DEFAULT_APP_THEME;
  const { resolvedTheme } = useTheme();
  const ring = themeTokens(appTheme, resolvedTheme === "dark" ? "dark" : "light")[
    "--theme-focus-ring"
  ];
  // A separately chosen terminal palette can need a different ring from the overlay chrome.
  const terminalRing =
    contrastRatio(ring, themeName.theme.background!) >= 3 ? ring : themeName.theme.foreground;
  const effectiveFontPx = getEffectiveTerminalFontPx(fontSize, fontSizePx);
  const display = useMemo(
    () => ({ fontSizePx: effectiveFontPx, themeConfig: themeName }),
    [effectiveFontPx, themeName],
  );

  // Live whenever the agent has a terminal, wherever else it shows (`AgentLiveTerminal`).
  const live = sessionId !== null;
  // ⌘W only: Ctrl+W belongs to the terminal, so off macOS there is no close chord to name.
  const closeChord = formatMetaOnlyDisplay("CmdOrCtrl+W");
  const closeHint = closeChord ? ` · ${closeChord} closes` : "";
  // A Finder file dropped on the popup's live terminal pastes its path into this agent's terminal,
  // through the same `term.paste()` seam a CLI tile's drop uses (bracketed paste per the live
  // mode, then the session's input route). The popup covers any tile under it, so only it lights.
  const liveRef = useRef(live);
  useEffect(() => {
    liveRef.current = live;
  }, [live]);
  const disposedRef = useRef(false);
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);
  const pasteIntoTerminal = useCallback(
    (text: string) => {
      if (sessionId === null) return;
      manager.terminal(sessionId as TerminalDisplayReference)?.paste(text);
    },
    [manager, sessionId],
  );
  const isDragOver = useTerminalDragDrop(pasteIntoTerminal, liveRef, disposedRef, bodyRef);
  // Without a live terminal to take focus, the popup's primary action does (else its first control): as
  // it opens, and when its terminal goes on screen in the CLI while focus was in it here. Focus
  // that moved anywhere else (into the CLI tile that took the terminal) stays there. The move
  // waits a frame, so the key that was being typed into the terminal never presses the button.
  const wasLive = useRef<boolean | null>(null);
  useEffect(() => {
    const opening = wasLive.current === null;
    wasLive.current = live;
    const dialog = dialogRef.current;
    // A live terminal waits for a click: the popup itself has focus until then.
    if (live) {
      if (opening) dialog?.focus({ preventScroll: true });
      return;
    }
    // Its primary action, else its first control (the Chat | CLI switch), else the popup itself.
    const focusPrimary = () =>
      (
        dialog?.querySelector<HTMLElement>("[data-primary]") ??
        dialog?.querySelector("button") ??
        dialog
      )?.focus();
    if (opening) {
      focusPrimary();
      return;
    }
    const active = document.activeElement;
    if (active !== null && active !== document.body && !dialog?.contains(active)) return;
    const frame = requestAnimationFrame(() => {
      const now = document.activeElement;
      if (now === null || now === document.body || dialog?.contains(now)) focusPrimary();
    });
    return () => cancelAnimationFrame(frame);
  }, [live, dialogRef]);
  return (
    <QuickViewFrame
      frameRef={dialogRef}
      anchor={anchor}
      size={AGENT_POPUP_SIZE}
      // The agent's own overlay surface and entrance, as its row popover had.
      className="ag-quick-send ag-quick-view"
      name={name}
      testId="agent-quick-send"
      // Its terminal is not a CLI tab: the CLI's terminal verbs leave it be.
      frameAttrs={{ [TERMINAL_POPUP_ATTR]: "", "data-switched": switched ? "" : undefined }}
      icon={<AgentHeadFace name={name} face={face} mark={mark} />}
      detail={
        <AgentHeadStatus
          statusWord={statusWord}
          subagents={nativeSubagents}
          workspace={workspace}
        />
      }
      banner={<AgentAsk name={name} ask={ask} />}
      actions={view && <PopupViewSwitch shown={view.shown} onChange={view.onChange} />}
      primary="Go to tile"
      onPrimary={onShowInCli}
      onClose={onClose}
      keepEscape={inTerminal}
      // The facts line and the question sit under the header; the terminal alone takes the size.
      subhead={details}
      sizedBody={live}
      note={
        live
          ? terminalFocused
            ? `Typing to ${name} · Esc goes to ${name}${closeHint}`
            : `Click the terminal to type to ${name}${closeHint}`
          : undefined
      }
    >
      {live && (
        <div
          ref={bodyRef}
          className={`ag-quick-send-terminal h-full${isDragOver ? " terminal-drag-over" : ""}`}
          style={
            {
              background: themeName.theme.background,
              "--ag-terminal-focus-ring": terminalRing,
            } as CSSProperties
          }
          onFocusCapture={() => setTerminalFocused(true)}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setTerminalFocused(false);
          }}
        >
          <AgentLiveTerminal
            sessionId={sessionId as TerminalDisplayReference}
            display={display}
            manager={manager}
          />
        </div>
      )}
      {sessionId === null && (
        <div className="ag-quick-send-note">
          <span>
            {offlineMachine
              ? `${offlineMachine} is offline, so ${name}'s terminal can't be shown until it reconnects.`
              : `${name} has no live terminal to message right now.`}
          </span>
        </div>
      )}
    </QuickViewFrame>
  );
}
