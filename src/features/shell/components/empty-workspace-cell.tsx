// SPDX-License-Identifier: MIT
/**
 * The two cells a story workspace shows in place of a blank, tiles on only.
 *
 * - The empty workspace cell, when every tile of the story workspace has closed: it says so, and
 *   names the story's agents that keep running. Show agents (N) opens the agent tile of each agent
 *   running on the story, other teams' included; with none running, Start story lead opens the
 *   launch sheet on the team's story lead. Open story page opens the story page tile, and More
 *   holds Reopen closed tile, the ⇧⌘T action. Until the session list is read it offers neither
 *   primary, so it never flashes Start story lead over agents that run.
 * - The agent cell of a story with no story lead: the CLI empty state's own actions, Start an
 *   agent and Open workspace, inside the workspace's cell.
 *
 * Each action checks the tiles flag before it acts; with tiles off neither cell mounts.
 */
import { ChevronDown } from "lucide-react";
import { memo, useMemo } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { storyLaunchPrompt } from "@/features/story-launch/story-agent-launch";
import { useStoryAgentLaunch } from "@/features/story-launch/use-story-agent-launch";
import { TerminalEmptyState } from "@/features/viewer/components/terminal-empty-state";
import { agentKeyOfHandle } from "@/features/viewer/lib/session-of-agent-key";
import { ENDED, storyLead, storyPageKey } from "@/features/viewer/lib/story-workspace";
import { openKeyInTiles } from "@/features/viewer/lib/tile-key-actions";
import { startAgentInTeam } from "@/features/weft/lib/open-fresh-agent";
import { AppButton } from "@/shared/components/app-button";
import { useTeamContentContext } from "@/shared/hooks/use-team-content-context";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { findShortcutAction } from "@/shared/lib/shortcuts/registry";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useUiStore } from "@/shared/stores/ui-store";

const REOPEN = "viewer.reopen-closed-tab";
/** An agent a team names its story lead. */
const STORY_LEAD = /story[-_ ]?lead/i;

interface StoryAgent {
  key: string;
  /** "story lead" for the story's lead, else the agent's name. */
  name: string;
}

/** The agents running on `storyId`, any team, or null until the session list is read. Joined
 *  into one string so an update about another story's agent re-renders nothing. */
function useStoryAgents(storyId: string): StoryAgent[] | null {
  const joined = useInboxSessionsStore((s) => {
    if (s.sessions === null) return null;
    const lead = storyLead(storyId, s.sessions);
    return s.sessions
      .filter((row) => row.story === storyId && !ENDED.has(row.state))
      .flatMap((row) => {
        const key = agentKeyOfHandle(row.handle);
        if (!key) return [];
        const name = row === lead ? "story lead" : key.slice(key.lastIndexOf("/") + 1);
        return [`${key}\t${name}`];
      })
      .join("\n");
  });
  return useMemo(
    () =>
      joined === null
        ? null
        : joined
          ? joined.split("\n").map((entry) => {
              const [key, name] = entry.split("\t");
              return { key, name };
            })
          : [],
    [joined],
  );
}

/** "Its story lead, ux and design keep running." */
export function keepRunningLine(names: readonly string[]): string {
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  return `Its ${list} ${names.length > 1 ? "keep" : "keeps"} running.`;
}

/** Runs `act` once the tiles flag says on. */
function whenTiles(act: () => void) {
  return () => void tilesEnabled().then((on) => on && act());
}

export const EmptyWorkspaceCell = memo(function EmptyWorkspaceCell({
  teamKey,
  storyId,
  storyFilePath,
}: {
  teamKey: string;
  storyId: string;
  storyFilePath: string;
}) {
  const agents = useStoryAgents(storyId);
  const agentKeys = agents?.map((agent) => agent.key) ?? [];
  const launch = useStoryAgentLaunch(teamKey);
  const reopenKey = formatKeystrokeDisplay(useEffectiveShortcut(REOPEN));

  const showAgents = whenTiles(() => {
    for (const key of agentKeys) openKeyInTiles(teamKey, key, { empty: true });
  });
  const startLead = whenTiles(() => {
    const lead = launch?.agents.find((a) => STORY_LEAD.test(a.name) || STORY_LEAD.test(a.agentKey));
    openLaunchSheet({
      teamKey,
      ...(lead ? { agentKey: lead.agentKey } : {}),
      storyId,
      task: storyLaunchPrompt(storyFilePath),
    });
  });
  const openStoryPage = whenTiles(() =>
    openKeyInTiles(teamKey, storyPageKey(storyId), { empty: true }),
  );
  const reopenClosed = whenTiles(() => void findShortcutAction(REOPEN)?.run());

  return (
    <div
      data-testid="empty-workspace-cell"
      className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center"
    >
      <div className="max-w-sm">
        <p className="text-sm text-foreground">This workspace is empty.</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {agents && agents.length > 0
            ? `Every tile is closed. ${keepRunningLine(agents.map((agent) => agent.name))}`
            : "Every tile is closed."}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {agents === null ? null : agents.length > 0 ? (
          <AppButton size="sm" onClick={showAgents}>
            {`Show agents (${agents.length})`}
          </AppButton>
        ) : (
          <AppButton size="sm" onClick={startLead}>
            Start story lead
          </AppButton>
        )}
        <AppButton size="sm" variant="outline" onClick={openStoryPage}>
          Open story page
        </AppButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <AppButton size="sm" variant="ghost" aria-label="More">
              More
              <ChevronDown size={12} aria-hidden />
            </AppButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={reopenClosed}>
              Reopen closed tile
              {reopenKey && <DropdownMenuShortcut>{reopenKey}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
});

/** A story workspace's cell while the story has no lead and the workspace no terminal: the CLI
 *  empty state's actions, in its order. */
export const NoLeadAgentCell = memo(function NoLeadAgentCell({ teamKey }: { teamKey: string }) {
  const teamContent = useTeamContentContext(teamKey);
  const setWorkspacePaletteOpen = useUiStore((s) => s.setWorkspacePaletteOpen);
  return (
    <TerminalEmptyState
      onOpenWorkspace={whenTiles(() => setWorkspacePaletteOpen(true))}
      onStartAgent={whenTiles(() =>
        startAgentInTeam(
          teamKey,
          teamContent.kind === "ready" ? teamContent.source.teamContentPath : "",
        ),
      )}
      startAgentUnavailable={
        teamContent.kind === "ready"
          ? undefined
          : teamContent.kind === "loading"
            ? "Loading team content…"
            : "Team content is unavailable. Open or refresh this team to start an agent."
      }
    />
  );
});
