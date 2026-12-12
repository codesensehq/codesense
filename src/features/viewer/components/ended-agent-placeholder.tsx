// SPDX-License-Identifier: MIT
/**
 * An ended agent's tile: opening a workspace never launches an agent by itself, so an agent whose
 * session ended shows this placeholder instead. Resume opens the launch sheet filled in from the
 * ended session (nothing starts until the person launches it); Remove closes the tile. With the
 * story's worktree gone there is nothing to resume in, so the reason replaces Resume. A tab a
 * restart couldn't bring back with its conversation says why, and Start fresh relaunches it in
 * place, under its own name, with a new conversation.
 */
import { Button } from "@/components/ui/button";
import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";
import type { AgentSessionRow } from "@/tauri/commands";

import { agentKeyOfRevision } from "../lib/agent-rows";

export interface EndedAgentPlaceholderProps {
  /** The team whose tiles hold the agent's tile. */
  teamKey: string;
  /** The agent's name. */
  name: string;
  /** The story it worked on, if any. */
  storyId: string | null;
  /** The ended session's agents-list row, for Resume's launch fields. */
  row: AgentSessionRow | undefined;
  /** Why it can't resume: its worktree is gone (the story merged, in PR `pr` when known). */
  worktreeGone: { pr: number | null } | null;
  /** Why a restart couldn't resume its conversation, and how to start it fresh, when it can. */
  cantResume?: { reason: string; startFresh?: () => void };
  onRemove: () => void;
}

/** The reason an agent whose worktree is gone can't resume. */
export function endedReason(gone: { pr: number | null }): string {
  return `Ended: the story merged${gone.pr ? ` in #${gone.pr}` : ""}`;
}

export function EndedAgentPlaceholder({
  teamKey,
  name,
  storyId,
  row,
  worktreeGone,
  cantResume,
  onRemove,
}: EndedAgentPlaceholderProps) {
  const resume = () =>
    openLaunchSheet({
      teamKey,
      agentKey: agentKeyOfRevision(row?.agentRevision) ?? undefined,
      name,
      role: row?.role ?? undefined,
      managerHandle: row?.launchedBy ?? undefined,
      storyId: storyId ?? undefined,
      task: row?.startedWith ?? undefined,
      face: row?.avatar ?? undefined,
    });
  return (
    <div
      role="group"
      aria-label={`${name} ended`}
      data-testid="ended-agent-placeholder"
      className="flex h-full min-h-0 flex-col items-center justify-center gap-3 p-4 text-sm text-muted-foreground"
    >
      <p>
        <span className="font-medium text-foreground">{name}</span> ended.
      </p>
      {worktreeGone && <p data-testid="ended-agent-reason">{endedReason(worktreeGone)}</p>}
      {!worktreeGone && cantResume && <p data-testid="agent-cant-resume">{cantResume.reason}</p>}
      <div className="flex gap-2">
        {!worktreeGone && cantResume?.startFresh && (
          <Button size="sm" data-testid="agent-start-fresh" onClick={cantResume.startFresh}>
            Start fresh
          </Button>
        )}
        {!worktreeGone && !cantResume?.startFresh && (
          <Button size="sm" onClick={resume}>
            Resume
          </Button>
        )}
        <Button size="sm" variant="outline" onClick={onRemove}>
          Remove
        </Button>
      </div>
    </div>
  );
}
