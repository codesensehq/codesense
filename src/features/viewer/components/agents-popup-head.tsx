// SPDX-License-Identifier: MIT
import { useCallback, useEffect, type RefObject } from "react";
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

/** The quick view's Chat | CLI view and its switch; absent, the view shows no switch. */
export interface AgentViewProps {
  view?: { shown: AgentPopoverView; onChange: (view: AgentPopoverView) => void };
}

const VIEWS: readonly { view: AgentPopoverView; label: string; Icon: typeof MessageSquare }[] = [
  { view: "chat", label: "Chat", Icon: MessageSquare },
  { view: "cli", label: "CLI", Icon: SquareTerminal },
];

/** The popup's Chat | CLI switch: two icons, the shown one pressed, each naming its shortcut on
 *  hover (the tile's ⌘I, which toggles). */
export function PopupViewSwitch({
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
  view: AgentViewProps["view"],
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

/** The question the agent waits on, as a line above the quick view's header: named for what it
 *  is, since read on its own the question alone does not say who asks it. */
export function AgentAsk({ name, ask }: { name: string; ask?: string | null }) {
  if (!ask) return null;
  return (
    <div className="ag-quick-send-ask" role="note" aria-label={`${name} asks`}>
      Waiting on you · {ask}
    </div>
  );
}

/** The agent's face with its status mark, as the quick view's header icon. */
export function AgentHeadFace({
  name,
  face,
  mark,
}: {
  name: string;
  face?: AgentFace;
  mark?: StatusMarkKind;
}) {
  return (
    <span className="ag-quick-send-face">
      <AgentFaceView
        face={face ?? { kind: "mark", text: initialsOf(name), color: null }}
        size={20}
      />
      {mark && <StatusMark mark={mark} size={7} />}
    </span>
  );
}

/** The agent's status (its subagents part of it) and its workspace, as the header's second line. */
export function AgentHeadStatus({
  statusWord,
  subagents = 0,
  workspace,
}: {
  statusWord: string;
  subagents?: number;
  workspace: string | null;
}) {
  return (
    <span className="ag-quick-send-meta">
      <span className="ag-quick-send-state">
        {statusWord}
        <SubagentMark count={subagents} />
      </span>
      {workspace && <span className="ag-quick-send-workspace"> · {workspace}</span>}
    </span>
  );
}
