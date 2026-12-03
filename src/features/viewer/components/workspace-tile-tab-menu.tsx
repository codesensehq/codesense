// SPDX-License-Identifier: MIT
/**
 * A workspace tile's terminal tab ⋯ and right-click rows, with tiles on: the strip tab menu's
 * own verbs for this tile's workspace. Remind this agent… (an interactive agent that runs), then
 * Hide, Restart (a local tab whose process ended) and End…, then the agent's Role ▸ and Face ▸,
 * Edit agent (a saved agent) and Sessions ▸ (its role's sessions). A plain shell has only Hide,
 * Restart and End….
 */
import { Check } from "lucide-react";

import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "@/components/ui/dropdown-menu";
import { openAgentEditor } from "@/features/agents/agents-virtual-tab";
import { useAllAgentRowsStore } from "@/features/agents/lib/agent-names";
import { useTabAgentLook } from "@/features/viewer/hooks/use-tab-agent-look";
import { useTabTimerAgent } from "@/features/viewer/hooks/use-tab-timer-agent";
import { useAgentListProjectionStore } from "@/features/viewer/lib/agent-list-projection";
import { agentKeyOfRevision } from "@/features/viewer/lib/agent-rows";
import type { TerminalTab } from "@/features/viewer/lib/cli-workspace/store/viewer-access";
import { isAgentSession } from "@/features/viewer/lib/hand-agents";
import {
  jumpToSessionDivider,
  sessionSub,
  useRoleChatSessions,
} from "@/features/viewer/lib/role-chat-sessions";

import { DROPDOWN_MENU_KIT, FaceChoices, RoleChoices } from "./agent-identity-menus";
import { useSessionEnd } from "./session-status-mark";

export interface WorkspaceTabMenuActions {
  onHideTab: (tabId: string) => void;
  onEndTab: (tabId: string) => void;
  onRestartTab: (tabId: string) => void;
}

export function WorkspaceTabMenu({
  tab,
  actions,
  onRemind,
}: {
  tab: TerminalTab;
  actions: WorkspaceTabMenuActions;
  /** Opens Remind this agent… for the tab; the popover outlives the menu. */
  onRemind: (tabId: string) => void;
}) {
  const ended = useSessionEnd(tab.sessionId, tab.exit) !== null;
  const timerAgent = useTabTimerAgent(tab.sessionId);
  const look = useTabAgentLook(tab.sessionId);
  const row = useAgentListProjectionStore((s) =>
    s.sessions?.find((r) => isAgentSession(r) && r.sessionId === tab.sessionId),
  );
  const agentKey = agentKeyOfRevision(row?.agentRevision);
  const definition = useAllAgentRowsStore((s) => s.rows?.find((agent) => agent.key === agentKey));
  const roleSessions = useRoleChatSessions(row?.handle ?? "");
  const editable = !!agentKey && !!definition && definition.scope !== "builtin";

  return (
    <>
      {timerAgent && !ended && (
        <>
          <DropdownMenuItem data-testid="tile-tab-menu-remind" onSelect={() => onRemind(tab.id)}>
            Remind this agent…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem onSelect={() => actions.onHideTab(tab.id)}>Hide</DropdownMenuItem>
      {/* Restart: only once a local tab's process ended, like its pane's ended bar. */}
      {ended && !tab.origin && (
        <DropdownMenuItem onSelect={() => actions.onRestartTab(tab.id)}>Restart</DropdownMenuItem>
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
    </>
  );
}
