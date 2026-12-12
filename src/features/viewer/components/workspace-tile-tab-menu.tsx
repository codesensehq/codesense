// SPDX-License-Identifier: MIT
/**
 * A workspace tile's terminal tab ⋯ and right-click rows, with tiles on: the strip tab menu's
 * own verbs for this tile's workspace. The other view first (Chat or CLI), for an agent's tab in
 * a bar too narrow for its flip, so the way between them is always there. Remind this agent… (an interactive agent that runs), then
 * Hide, Restart (a local tab whose process ended, or whose agent ended in a shell that still
 * runs: the agent launched again there) and End…, then the agent's Role ▸ and Face ▸, Edit agent
 * (a saved agent) and Sessions ▸ (its role's sessions), running or ended, then the strip
 * caption's tools: Open in editor and Open diff (the tile's code editor and diff, where its workspace has them),
 * Copy path and Copy ▸ its branch and commit SHA. A plain shell has no agent rows.
 */
import { Check, MessageSquare, SquareTerminal } from "lucide-react";
import { toast } from "sonner";

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { openAgentEditor } from "@/features/agents/agents-virtual-tab";
import { useAgentRows } from "@/features/agents/lib/agent-names";
import { useSessionPrompt } from "@/features/viewer/hooks/use-session-prompt";
import { useTabAgentLook } from "@/features/viewer/hooks/use-tab-agent-look";
import { useTabTimerAgent } from "@/features/viewer/hooks/use-tab-timer-agent";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { agentKeyOfRevision, isFleetAgent } from "@/features/viewer/lib/agent-rows";
import {
  toggleSourceDiffShownAction,
  toggleWorktreeEditorOpenAction,
  useSessionHomeWorkspace,
  useSourceDiffShown,
  useWorktreeEditorOpen,
} from "@/features/viewer/lib/cli-workspace/store/terminal-selectors";
import type { TerminalTab } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { restartCrashedAgent } from "@/features/viewer/lib/agent-tile-actions";
import {
  jumpToSessionDivider,
  sessionSub,
  useRoleChatSessions,
} from "@/features/viewer/lib/role-chat-sessions";

import {
  showAgentChat,
  showAgentCli,
  useAgentChatShown,
  useTabAgentCli,
} from "@/features/viewer/stores/agent-inbox-rail-store";
import { ariaKeyshortcuts, formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { getKindCapabilities } from "@/shared/lib/workspace-kind-capabilities";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useTabBarFit } from "@/shared/tiling/use-tile-size-class";
import { useAgentStateStore } from "@/shared/stores/agent-state-store";

import { focusTileCell } from "../lib/tile-key-actions";
import { DROPDOWN_MENU_KIT, FaceChoices, RoleChoices } from "./agent-identity-menus";
import { useSessionEnd } from "./session-status-mark";

export interface WorkspaceTabMenuActions {
  onHideTab: (tabId: string) => void;
  onEndTab: (tabId: string) => void;
  onRestartTab: (tabId: string) => void;
}

/** Copies `text` to the clipboard and says whether it worked, as the strip caption does. */
function copyText(text: string, what: string) {
  const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
  if (!clipboard) {
    toast.error(`Couldn't copy the ${what}`);
    return;
  }
  void clipboard
    .writeText(text)
    .then(() => toast.success(`Copied ${what}`))
    .catch(() => toast.error(`Couldn't copy the ${what}`));
}

/** An agent tab's row for the other view, while its bar has no room for the flip: "Chat" while
 *  the CLI shows, "CLI" while the chat does, with ⌘I. An agent's tab keeps it once the agent
 *  ended, its Chat showing the history (`agent`); a shell has none. */
function ViewRow({ tab, agent }: { tab: TerminalTab; agent: boolean }) {
  const chatShown = useAgentChatShown(tab.sessionId);
  const { running } = useTabAgentCli(tab.sessionId);
  const key = useEffectiveShortcut("viewer.toggle-agent-inbox");
  const fit = useTabBarFit();
  if ((!running && !agent) || fit.folders) return null;
  const to = chatShown ? "cli" : "chat";
  const Icon = to === "chat" ? MessageSquare : SquareTerminal;
  return (
    <>
      <DropdownMenuItem
        aria-keyshortcuts={key ? ariaKeyshortcuts(key) : undefined}
        data-agent-view-row={to}
        onSelect={() => {
          if (to === "chat") showAgentChat(tab.sessionId, "focus", { ended: agent });
          else showAgentCli(tab.sessionId, "focus");
        }}
      >
        <Icon aria-hidden />
        {to === "chat" ? "Chat" : "CLI"}
        {key && (
          <DropdownMenuShortcut aria-hidden>{formatKeystrokeDisplay(key)}</DropdownMenuShortcut>
        )}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** The strip caption's tools for `tab`, in its workspace of `teamKey`. */
function CaptionToolRows({ tab, teamKey }: { tab: TerminalTab; teamKey: string }) {
  const ws = useSessionHomeWorkspace(tab.sessionId);
  const diffOpen = useSourceDiffShown(tab.sessionId);
  const editorOpen = useWorktreeEditorOpen(tab.sessionId);
  const prompt = useSessionPrompt(tab.sessionId);
  const cwd = prompt?.cwd?.trim() ? prompt.cwd : null;
  const git = prompt?.git ?? null;
  const branch = git && !git.detached ? git.branch : null;
  const sha = git?.sha ?? null;
  const caps = ws ? getKindCapabilities(ws.kind) : null;
  const triple = ws ? { sessionId: tab.sessionId, workspaceId: ws.id, teamKey } : null;
  return (
    <>
      {triple && caps?.sourceCapable && !editorOpen && (
        <DropdownMenuItem onSelect={() => toggleWorktreeEditorOpenAction(triple)}>
          Open in editor
        </DropdownMenuItem>
      )}
      {triple && caps?.diffCapable && !diffOpen && (
        <DropdownMenuItem
          onSelect={() => {
            // The diff opens over the focused tile's terminal, so the tile is focused first.
            focusTileCell(teamKey, triple.workspaceId);
            toggleSourceDiffShownAction(triple);
          }}
        >
          Open diff
        </DropdownMenuItem>
      )}
      <DropdownMenuItem disabled={!cwd} onSelect={() => cwd && copyText(cwd, "path")}>
        Copy path
      </DropdownMenuItem>
      {(branch || sha) && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Copy</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {branch && (
              <DropdownMenuItem onSelect={() => copyText(branch, "branch name")}>
                Branch name
              </DropdownMenuItem>
            )}
            {sha && (
              <DropdownMenuItem onSelect={() => copyText(sha, "commit SHA")}>
                Commit SHA
              </DropdownMenuItem>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
    </>
  );
}

export function WorkspaceTabMenu({
  tab,
  teamKey,
  actions,
  onRemind,
}: {
  tab: TerminalTab;
  /** The team whose workspace holds the tab. */
  teamKey: string;
  actions: WorkspaceTabMenuActions;
  /** Opens Remind this agent… for the tab; the popover outlives the menu. */
  onRemind: (tabId: string) => void;
}) {
  const ended = useSessionEnd(tab.sessionId, tab.exit) !== null;
  const timerAgent = useTabTimerAgent(tab.sessionId);
  const look = useTabAgentLook(tab.sessionId);
  // The tab's agent, running or ended: the roster keeps an ended agent's row.
  const row = useAgentListProjectionStore((s) =>
    s.sessions?.find((r) => isFleetAgent(r) && r.sessionId === tab.sessionId),
  );
  // An agent that ended in a shell that still runs goes in again with the line it was launched
  // with, as a crashed agent's Restart does; a hand-started one has no line to run.
  const relaunch = useAgentStateStore((s) => {
    const launch = s.launchBySession[tab.sessionId];
    return !!launch && !launch.exec;
  });
  const agentEnded = !ended && !!row && !row.alive && relaunch;
  const agentKey = agentKeyOfRevision(row?.agentRevision);
  // Read live while the menu is open: no other reader may be keeping the list.
  const definition = useAgentRows().rows?.find((agent) => agent.key === agentKey);
  const roleSessions = useRoleChatSessions(row?.handle ?? "");
  const editable = !!agentKey && !!definition && definition.scope !== "builtin";

  return (
    <>
      <ViewRow tab={tab} agent={!!row} />
      {timerAgent && !ended && (
        <>
          <DropdownMenuItem data-testid="tile-tab-menu-remind" onSelect={() => onRemind(tab.id)}>
            Remind this agent…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem onSelect={() => actions.onHideTab(tab.id)}>Hide</DropdownMenuItem>
      {/* Restart: only once a local tab's process ended, like its pane's ended bar, or its agent
          ended in the shell. */}
      {ended && !tab.origin && (
        <DropdownMenuItem onSelect={() => actions.onRestartTab(tab.id)}>Restart</DropdownMenuItem>
      )}
      {agentEnded && !tab.origin && (
        <DropdownMenuItem onSelect={() => restartCrashedAgent(tab.sessionId)}>
          Restart
        </DropdownMenuItem>
      )}
      <DropdownMenuItem onSelect={() => actions.onEndTab(tab.id)}>End…</DropdownMenuItem>
      {(look || editable || roleSessions.length > 0) && <DropdownMenuSeparator />}
      {look && (
        <>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Role</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <RoleChoices kit={DROPDOWN_MENU_KIT} choice={look.choice} onChoose={look.onChoose} />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>Face</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <FaceChoices
                kit={DROPDOWN_MENU_KIT}
                choice={look.choice}
                avatars={look.avatars}
                onChoose={look.onChoose}
              />
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </>
      )}
      {editable && (
        <DropdownMenuItem onSelect={() => openAgentEditor(agentKey, definition.archived ?? false)}>
          Edit agent
        </DropdownMenuItem>
      )}
      {roleSessions.length > 0 && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Sessions</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {roleSessions.map((s, i) => (
              <DropdownMenuItem
                key={s.sessionId}
                data-testid="role-session-item"
                onSelect={() => s.endedAtMs !== null && jumpToSessionDivider(s.sessionId)}
              >
                <span className="flex w-full items-center gap-2">
                  {s.endedAtMs === null ? (
                    <Check className="size-3.5" />
                  ) : (
                    <span className="size-3.5" />
                  )}
                  <span>Session {roleSessions.length - i}</span>
                  <span className="ml-auto text-xs text-muted-foreground">{sessionSub(s)}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      <DropdownMenuSeparator />
      <CaptionToolRows tab={tab} teamKey={teamKey} />
    </>
  );
}
