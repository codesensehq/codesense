// SPDX-License-Identifier: MIT
/**
 * A story workspace's header, above its tiles while tiles are on: who launched the story's lead,
 * the story's id, title and stage (a press on the stage opens the stage picker), a needs chip
 * while something about the story waits on the person, the Party button once an agent joins the
 * workspace's room, the Diff button, and ⋯ (the story's team and its threads). Once the story merged it also reads the merged line and
 * offers "Close and keep the workspace".
 *
 * It is the `workspace-header` F6 stop, between the nav and the tiles. As it narrows the needs
 * chip shortens first, then the chain (down to "story lead ›"), then the title, which keeps
 * 160 px: the order comes from how much each part shrinks, so it follows the header's own fit and
 * not the window's width.
 *
 * A nested story workspace also starts with the breadcrumb (`workspace-breadcrumb.tsx`), which
 * folds its middle crumbs before it takes more than 40% of the row.
 *
 * Each part reads only what it shows: the chip reads the needs-you set narrowed to this story, so
 * another team's agent starting or asking re-renders the chip and nothing else here.
 */
import { MoreHorizontal } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuShortcut,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { goToSession } from "@/features/inbox/actions";
import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";
import { NO_PARENTS } from "@/features/workspaces-nav/lib/workspace-parents";
import { repoKeyOf } from "@/features/workspaces-nav/lib/workspace-group-migration";
import { useWorkspaceChat } from "@/features/workspace-chat/hooks/use-workspace-chat";
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import { StatusSelectorPopover } from "@/shared/components/status-selector-popover";
import { DimmedMenuItem } from "@/shared/components/dimmed-menu-item";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { parseTeamKey } from "@/shared/lib/team-key";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import {
  selectForegroundTileRoot,
  useViewerStore,
  type ViewerState,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { useMergedFacts } from "../hooks/use-merged-facts";
import { useStoryFacts } from "../hooks/use-story-facts";
import { useStoryDiff } from "../hooks/use-story-diff";
import { teamPlace, useWaitingItems } from "../hooks/use-waiting-set";
import { useActiveWorkspaceId } from "../lib/cli-workspace/store/terminal-selectors";
import { closeAndKeepInApp } from "../lib/story-workspace-app";
import { agentsClosingEnds, isMergedStage, type CloseAndKeepResult } from "../lib/close-and-keep";
import { agentKeyOfHandle } from "../lib/session-of-agent-key";
import { ENDED, storyLead } from "../lib/story-workspace";
import { useAgentInboxRailStore } from "../stores/agent-inbox-rail-store";
import { openKeyInTiles } from "../lib/tile-key-actions";
import { AbsentAgentsItem } from "./workspace-header-slot";
import { partyReason, partyTarget } from "../lib/party-member";
import { openPartyChat } from "../lib/open-party-tab";
import { WorkspacePartyButton } from "./workspace-party-button";
import { useBreadcrumb, WorkspaceBreadcrumb, type Breadcrumb } from "./workspace-breadcrumb";
import {
  leadChain,
  mergedLine,
  needsChipText,
  spanText,
  storyNeeds,
  type NeedsYouRow,
} from "../lib/workspace-header-model";

/** The header's row: its height is the one the tiles below are laid out under. */
const HEADER_ROW = "h-8 min-w-0 shrink-0 border-b border-border";

/** The header of `teamKey`'s active workspace when it is a story's, or when it is nested or has
 *  child workspaces, which get the breadcrumb alone. Any other workspace has no header row: the
 *  top row's active pill names it, and its room's Party chat opens with ⌥⌘G, as a Party tab in the
 *  tiles. The row is held while such a workspace is a tile on screen, so the tiles never move as a
 *  click makes it active and its header fills in. */
export function StoryWorkspaceHeader({ teamKey }: { teamKey: string | null }) {
  const activeId = useActiveWorkspaceId(teamKey ?? "");
  const workspace = useViewerStore((s) =>
    teamKey && activeId ? s.workspaces[teamKey]?.find((w) => w.id === activeId) : undefined,
  );
  const headed = useViewerStore((s) => !!teamKey && headedTileOnScreen(s, teamKey));
  const breadcrumb = useBreadcrumb(teamKey, activeId);
  if (teamKey && workspace?.kind === "story" && workspace.storyId) {
    return <WorkspaceHeader teamKey={teamKey} workspace={workspace} storyId={workspace.storyId} />;
  }
  if (teamKey && activeId && breadcrumb) {
    return <BreadcrumbHeader teamKey={teamKey} workspaceId={activeId} breadcrumb={breadcrumb} />;
  }
  if (!headed) return null;
  return <div aria-hidden data-workspace-header-row="" className={HEADER_ROW} />;
}

/** Whether one of `teamKey`'s story workspaces, or one that sits in the tree of workspaces, is a
 *  leaf of the tiles on screen. */
function headedTileOnScreen(s: ViewerState, teamKey: string): boolean {
  const leaves = new Set(leafWorkspaceIds(selectForegroundTileRoot(s, teamKey)));
  const parents = s.workspaceParentsByRepo[repoKeyOf(teamKey)] ?? NO_PARENTS;
  const placed = new Set([...Object.keys(parents), ...Object.values(parents)]);
  return !!s.workspaces[teamKey]?.some(
    (w) => leaves.has(w.id) && ((w.kind === "story" && w.storyId) || placed.has(w.id)),
  );
}

/** A nested workspace's header: the breadcrumb alone, an F6 stop above the tiles. */
function BreadcrumbHeader({
  teamKey,
  workspaceId,
  breadcrumb,
}: {
  teamKey: string;
  workspaceId: string;
  breadcrumb: Breadcrumb;
}) {
  const landmarkRef = useLandmark("workspace-header");
  return (
    <div
      ref={landmarkRef}
      role="toolbar"
      aria-label="Workspace header"
      data-testid="workspace-header"
      className={`${HEADER_ROW} flex items-center gap-2 overflow-hidden px-2 text-xs`}
    >
      <WorkspaceBreadcrumb
        teamKey={teamKey}
        workspaceId={workspaceId}
        breadcrumb={breadcrumb}
        cap={1}
      />
    </div>
  );
}

/** The story's stage pill: a press opens the stage picker, as the CLI area's tile does. A
 *  workspace whose stage the pipeline has not read yet shows the pill alone. */
function HeaderStage({
  teamKey,
  workspace,
  label,
}: {
  teamKey: string;
  workspace: Workspace;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const changeStoryStatus = useViewerStore((s) => s.changeStoryStatus);
  const pill = (
    <span
      className="shrink-0 rounded-full border border-border px-1.5 text-muted-foreground"
      data-testid="workspace-header-stage"
    >
      {label}
    </span>
  );
  if (!workspace.storyStatus) return pill;
  return (
    <StatusSelectorPopover
      currentStatus={workspace.storyStatus}
      onSelect={(status) => changeStoryStatus(teamKey, workspace.id, status)}
      open={open}
      onOpenChange={setOpen}
      triggerAriaLabel={`Stage: ${label}. Change stage`}
    >
      {pill}
    </StatusSelectorPopover>
  );
}

export function WorkspaceHeader({
  teamKey,
  workspace,
  storyId,
}: {
  teamKey: string;
  workspace: Workspace;
  storyId: string;
}) {
  const landmarkRef = useLandmark("workspace-header");
  const breadcrumb = useBreadcrumb(teamKey, workspace.id);
  // Read again when the stage changes, from the stage picker or anywhere else.
  const facts = useStoryFacts(workspace.storyFilePath, workspace.storyStatus);
  const title = facts.title ?? workspace.storyTitle ?? null;
  const merged = isMergedStage(facts.stage);
  // The Party tab's room is the workspace's own, never the lead's binding.
  const room = chatIdForWorkspace(workspace);
  return (
    <div
      ref={landmarkRef}
      role="toolbar"
      aria-label="Workspace header"
      data-testid="workspace-header"
      className={`${HEADER_ROW} flex items-center gap-2 overflow-hidden px-2 text-xs`}
    >
      {breadcrumb && (
        <WorkspaceBreadcrumb
          teamKey={teamKey}
          workspaceId={workspace.id}
          breadcrumb={breadcrumb}
          cap={0.4}
        />
      )}
      <LeadChain storyId={storyId} />
      <span className="shrink-0 font-medium" data-testid="workspace-header-id">
        {storyId}
      </span>
      {title && (
        <span
          className="min-w-[160px] shrink truncate"
          style={{ flexShrink: 1 }}
          data-testid="workspace-header-title"
          title={title}
        >
          {title}
        </span>
      )}
      {facts.stage && (
        <HeaderStage
          teamKey={teamKey}
          workspace={workspace}
          label={merged ? "Done" : facts.stage}
        />
      )}
      <NeedsChip teamKey={teamKey} storyId={storyId} />
      <span className="ml-auto" />
      {room && <WorkspacePartyButton teamKey={teamKey} storyId={storyId} room={room} />}
      <DiffButton teamKey={teamKey} storyId={storyId} merged={merged} />
      <HeaderMenu teamKey={teamKey} storyId={storyId} workspace={workspace} />
      {merged && (
        <MergedClose teamKey={teamKey} workspaceId={workspace.id} storyId={storyId} pr={facts.pr} />
      )}
    </div>
  );
}

/**
 * How the header gives up width as it narrows: the needs chip first, then the chain, then the
 * title (which keeps 160 px). Flex shrink weighs each factor by the item's width, so the factors
 * are far enough apart that each item gives up next to nothing until the one before it is at its
 * least. The trigger is the header's fit, not the window's width.
 */
const CHIP_SHRINK = 1_000_000;
const CHAIN_SHRINK = 10_000;

/** "Foreman › ‹lead› › story lead": who launched the story's lead, root first. It shrinks after
 *  the chip, clipping the launchers from the left so "story lead" stays. */
const LeadChain = memo(function LeadChain({ storyId }: { storyId: string }) {
  useWatchInboxSessions();
  const names = useInboxSessionsStore(
    useShallow((s) => {
      const lead = storyLead(storyId, s.sessions);
      return lead ? leadChain(lead, s.sessions) : null;
    }),
  );
  if (names === null) {
    return (
      <span className="shrink-0 text-muted-foreground" data-testid="workspace-header-chain">
        no story lead
      </span>
    );
  }
  return (
    <span
      className="flex min-w-0 justify-end overflow-hidden whitespace-nowrap text-muted-foreground"
      style={{ flexShrink: CHAIN_SHRINK }}
      data-testid="workspace-header-chain"
    >
      {names.length > 0 && (
        <span
          className="min-w-0 shrink overflow-hidden"
          style={{ direction: "rtl" }}
          data-testid="workspace-header-chain-up"
        >
          <bdi>{names.map((name) => `${name} › `).join("")}</bdi>
        </span>
      )}
      <span className="shrink-0">story lead</span>
    </span>
  );
});

/** The story's needs-you items: the host's set for the team, narrowed to the story's sessions. */
function useStoryWaiting(teamKey: string, storyId: string): NeedsYouRow[] {
  const rows = useWaitingItems(teamPlace(teamKey));
  const sessions = useInboxSessionsStore((s) => s.sessions);
  return useMemo(
    () => (rows ? storyNeeds(rows, sessions, storyId) : []),
    [rows, sessions, storyId],
  );
}

/** "‹N› ‹kind›: ‹summary›" with Answer, only while something about the story waits. */
const NeedsChip = memo(function NeedsChip({
  teamKey,
  storyId,
}: {
  teamKey: string;
  storyId: string;
}) {
  const items = useStoryWaiting(teamKey, storyId);
  const text = needsChipText(items);
  const sessions = useInboxSessionsStore((s) => s.sessions);
  if (!text) return null;
  const first = items[0];
  const answer = () => {
    const row = sessions?.find((r) => r.sessionId === first.session || r.handle === first.session);
    if (row) void goToSession(row.handle);
  };
  return (
    <span
      className="flex min-w-0 items-center gap-1 rounded-full bg-muted px-1.5"
      style={{ flexShrink: CHIP_SHRINK }}
      data-testid="workspace-header-needs"
    >
      <span className="truncate" title={text} data-testid="workspace-header-needs-text">
        {text}
      </span>
      <button type="button" className="shrink-0 underline" onClick={answer}>
        Answer
      </button>
    </span>
  );
});

/** The Diff button: one plain button in five states. A live one opens or focuses the Diff tile;
 *  a dimmed one is `aria-disabled` and does nothing. */
const DiffButton = memo(function DiffButton({
  teamKey,
  storyId,
  merged,
}: {
  teamKey: string;
  storyId: string;
  merged: boolean;
}) {
  const { diff, face, key } = useStoryDiff(storyId, merged);
  return (
    <button
      type="button"
      data-testid="workspace-header-diff"
      data-state={diff.state}
      aria-disabled={face.live ? undefined : "true"}
      title={face.tip}
      className={`shrink-0 rounded px-1.5 hover:bg-muted ${face.live ? "" : "opacity-50"}`}
      onClick={() => {
        if (face.live && key) openKeyInTiles(teamKey, key);
      }}
    >
      {face.label}
    </button>
  );
});

/** ⋯: "Team: ‹team›" (the story's own team), "Story threads (N)" and "Party chat". */
function HeaderMenu({
  teamKey,
  storyId,
  workspace,
}: {
  teamKey: string;
  storyId: string;
  workspace: Workspace;
}) {
  const [open, setOpen] = useState(false);
  const { teamName } = parseTeamKey(teamKey);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="More"
          data-testid="workspace-header-more"
          className="shrink-0 rounded p-0.5 hover:bg-muted"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel data-testid="workspace-header-team">
          Team: {teamName ?? "none"}
        </DropdownMenuLabel>
        {open && (
          <StoryThreadsItem teamKey={teamKey} storyId={storyId} workspaceId={workspace.id} />
        )}
        {open && <PartyChatItem teamKey={teamKey} workspace={workspace} />}
        {open && <AbsentAgentsItem teamKey={teamKey} storyId={storyId} />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Story threads (N)": the story's own thread, read only while ⋯ is open. It shows the story
 *  lead's tile and opens the room it shares with the story's workspace there, in its chat's
 *  group pane. Dimmed, saying why, while no story lead is running. */
function StoryThreadsItem({
  teamKey,
  storyId,
  workspaceId,
}: {
  teamKey: string;
  storyId: string;
  workspaceId: string;
}) {
  const lead = useInboxSessionsStore(
    useShallow((s) => {
      const row = storyLead(storyId, s.sessions);
      return row?.sessionId && !ENDED.has(row.state)
        ? { handle: row.handle, sessionId: row.sessionId, room: row.chatWorkspaceId ?? null }
        : null;
    }),
  );
  const chat = useWorkspaceChat(lead?.room ?? workspaceId);
  const open = () => {
    if (!lead) return;
    const key = agentKeyOfHandle(lead.handle);
    if (key) openKeyInTiles(teamKey, key);
    useAgentInboxRailStore.getState().openGroup(lead.sessionId, { show: true });
  };
  return (
    <DimmedMenuItem
      reason={lead ? null : NO_STORY_LEAD}
      onSelect={open}
      data-testid="workspace-header-threads"
    >
      Story threads ({chat.messages?.length ?? 0})
    </DimmedMenuItem>
  );
}

const NO_STORY_LEAD = "No story lead is running.";

/** "Party chat": the workspace's room as a Party tab, as the header's Party button and ⌥⌘G open
 *  it (`partyTarget`). Dimmed, saying why, while no agent has joined the room. */
function PartyChatItem({ teamKey, workspace }: { teamKey: string; workspace: Workspace }) {
  const kind = useInboxSessionsStore((s) => partyTarget(workspace, s.sessions).kind);
  const keystroke = formatKeystrokeDisplay(useEffectiveShortcut("viewer.open-group-chat"));
  const reason = partyReason({ kind });
  return (
    <DimmedMenuItem
      reason={reason}
      onSelect={() => openPartyChat(teamKey, workspace)}
      data-testid="workspace-header-party-chat"
    >
      Party chat
      {keystroke && <DropdownMenuShortcut>{keystroke}</DropdownMenuShortcut>}
    </DimmedMenuItem>
  );
}

/** Once merged: "Merged in #‹n› after ‹duration›, $‹cost›", the agents closing ends, and "Close
 *  and keep the workspace", which ends them and keeps the arrangement. A working agent is never
 *  ended silently: the closing line names it and asks, and "Close when ‹agent› is done" closes
 *  once none of them is working. */
function MergedClose({
  teamKey,
  workspaceId,
  storyId,
  pr,
}: {
  teamKey: string;
  workspaceId: string;
  storyId: string;
  pr: number | null;
}) {
  const [refused, setRefused] = useState<Extract<CloseAndKeepResult, { closed: false }> | null>(
    null,
  );
  const [waiting, setWaiting] = useState(false);
  const facts = useMergedFacts(storyId, true);
  const ending = useInboxSessionsStore(
    useShallow((s) => agentsClosingEnds(storyId, s.sessions).map((row) => row.displayName)),
  );
  const busy = refused?.reason === "busyAgent" ? refused.busy : null;
  const busyNow = useInboxSessionsStore((s) =>
    busy
      ? busy.some((b) => s.sessions?.find((r) => r.handle === b.handle)?.state === "running")
      : false,
  );
  const close = async (endBusy: boolean) => {
    const result = await closeAndKeepInApp(teamKey, workspaceId, storyId, {
      merged: true,
      endBusy,
    });
    setRefused(result.closed ? null : result);
  };
  useEffect(() => {
    if (!waiting || busyNow) return;
    setWaiting(false);
    void close(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closes once, when the wait ends
  }, [waiting, busyNow]);
  const line = (
    <span className="shrink-0 text-muted-foreground" data-testid="workspace-header-merged">
      {mergedLine({
        pr: pr ?? facts.pr,
        duration: facts.spanMs === null ? null : spanText(facts.spanMs),
        cost: facts.costUsd,
      })}
    </span>
  );
  if (busy) {
    const names = busy.map((b) => b.name).join(", ");
    return (
      <span className="flex shrink-0 items-center gap-1" data-testid="workspace-header-closing">
        {line}
        <Button size="sm" variant="outline" disabled={waiting} onClick={() => setWaiting(true)}>
          Close when {names} is done
        </Button>
        <Button size="sm" variant="outline" onClick={() => void close(true)}>
          End {names} now
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setWaiting(false);
            setRefused(null);
          }}
        >
          Not now
        </Button>
      </span>
    );
  }
  return (
    <span className="flex shrink-0 items-center gap-1">
      {line}
      {ending.length > 0 && (
        <span className="text-muted-foreground" data-testid="workspace-header-closing-ends">
          Closing ends {ending.join(", ")}
        </span>
      )}
      {refused && (
        <span role="status" className="text-destructive" data-testid="workspace-header-close-error">
          {closeRefusalText(refused)}
        </span>
      )}
      <Button size="sm" variant="outline" onClick={() => void close(false)}>
        Close and keep the workspace
      </Button>
    </span>
  );
}

/** Why a merged close did not close, for a refusal other than a working agent. */
function closeRefusalText(refused: Extract<CloseAndKeepResult, { closed: false }>): string {
  switch (refused.reason) {
    case "sessionsUnknown":
      return "The agent list hasn't loaded yet, so nothing was closed. Try again.";
    case "notEnded":
      return `Couldn't end ${refused.failed.map((f) => f.name).join(", ")}; the workspace stays open.`;
    case "busyAgent":
      return "";
  }
}
