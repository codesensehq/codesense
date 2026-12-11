// SPDX-License-Identifier: MIT
import { useCallback, useEffect, type ReactNode, type RefObject } from "react";
import { AgentFaceView } from "./agent-identity";
import { SubagentMark } from "./subagent-mark";
import { initialsOf, type AgentFace } from "../lib/agent-list-view";
import { StatusMark } from "@/shared/components/status-mark";
import type { StatusMarkKind } from "@/shared/lib/status-mark";
import { MessageSquare, SquareTerminal } from "lucide-react";

import {
  ariaKeyshortcuts,
  formatKeystrokeDisplay,
  matchesKeystroke,
} from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import type { AgentPopoverView } from "../lib/agent-popover-view";

export interface PopupHeadProps {
  /** The agent's name. */
  name: string;
  face?: AgentFace;
  mark?: StatusMarkKind;
  subagents?: number;
  /** The row's status words, followed by the optional compact subagent mark. */
  statusWord: string;
  /** The workspace the agent works in, when it has one. */
  workspace: string | null;
  /** The question the agent is waiting on, shown above the header. */
  ask?: string | null;
  /** The view the popup shows, and the switch between its chat and its CLI; absent, no switch. */
  view?: { shown: AgentPopoverView; onChange: (view: AgentPopoverView) => void };
  /** Actions drawn after the switch, at the end of the header. */
  children?: ReactNode;
  /** What sits under the header: the facts line, the agent's question. */
  details?: ReactNode;
}

const VIEWS: readonly { view: AgentPopoverView; label: string; Icon: typeof MessageSquare }[] = [
  { view: "chat", label: "Chat", Icon: MessageSquare },
  { view: "cli", label: "CLI", Icon: SquareTerminal },
];

/** The popup's Chat | CLI switch: two icons, the shown one pressed, each naming its shortcut on
 *  hover (the tile's ⌘I, which toggles). */
function PopupViewSwitch({
  shown,
  onChange,
}: {
  shown: AgentPopoverView;
  onChange: (view: AgentPopoverView) => void;
}): React.JSX.Element {
  const key = useEffectiveShortcut("viewer.toggle-agent-inbox");
  const chord = key ? formatKeystrokeDisplay(key) : "";
  return (
    <div className="ag-popup-views" role="group" aria-label="View" data-testid="agent-popup-views">
      {VIEWS.map(({ view, label, Icon }) => (
        <button
          key={view}
          type="button"
          aria-label={label}
          aria-pressed={shown === view}
          aria-keyshortcuts={key ? ariaKeyshortcuts(key) : undefined}
          title={chord ? `${label} · ${chord}` : label}
          data-view={view}
          onClick={() => onChange(view)}
        >
          <Icon className="size-3.5" aria-hidden />
        </button>
      ))}
    </div>
  );
}

/** ⌘I (the tile's Chat | CLI key) inside the popup `dialog` flips its view, before the terminal or
 *  the composer sees it: the app's own ⌘I does not reach into a popup. */
export function usePopupViewKey(
  dialog: RefObject<HTMLElement | null>,
  view: PopupHeadProps["view"],
): void {
  const key = useEffectiveShortcut("viewer.toggle-agent-inbox");
  const shown = view?.shown;
  const onChange = view?.onChange;
  const onKey = useCallback(
    (event: KeyboardEvent) => {
      if (!key || !shown || !onChange || !matchesKeystroke(event, key, { macCmdOnly: true }))
        return;
      event.preventDefault();
      event.stopPropagation();
      onChange(shown === "chat" ? "cli" : "chat");
    },
    [key, shown, onChange],
  );
  useEffect(() => {
    const node = dialog.current;
    if (!node || !onChange) return;
    node.addEventListener("keydown", onKey, true);
    return () => node.removeEventListener("keydown", onKey, true);
  }, [dialog, onKey, onChange]);
}

/**
 * The head of the Agents pane's row popover, in its chat and its CLI alike: the question the agent
 * waits on, then its name, its status (its subagents part of it), its workspace and the Chat | CLI
 * switch, so both views name the agent the same way; under it, its details (the facts line and
 * the agent's question). It has no close button: a click outside the
 * popover closes it, and so does Escape, giving focus back to its row.
 */
export function PopupHead({
  name,
  face,
  mark,
  subagents = 0,
  statusWord,
  workspace,
  ask,
  view,
  children,
  details,
}: PopupHeadProps): React.JSX.Element {
  return (
    <>
      {ask && (
        // Named for what it is: read on its own, the question alone does not say who asks it.
        <div className="ag-quick-send-ask" role="note" aria-label={`${name} asks`}>
          Waiting on you · {ask}
        </div>
      )}
      <div className="ag-quick-send-head">
        <span className="ag-quick-send-face">
          <AgentFaceView
            face={face ?? { kind: "mark", text: initialsOf(name), color: null }}
            size={20}
          />
          {mark && <StatusMark mark={mark} size={7} />}
        </span>
        <span className="ag-quick-send-name">{name}</span>
        <span className="ag-quick-send-meta">
          <span className="ag-quick-send-state">
            {statusWord}
            <SubagentMark count={subagents} />
          </span>
          {workspace && <span className="ag-quick-send-workspace"> · {workspace}</span>}
        </span>
        {view && <PopupViewSwitch shown={view.shown} onChange={view.onChange} />}
        {children}
      </div>
      {details}
    </>
  );
}
