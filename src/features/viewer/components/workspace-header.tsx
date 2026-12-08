// SPDX-License-Identifier: MIT
/**
 * A story workspace's header, drawn at the top of the workspace's own tile (`tile-host-mount.tsx`)
 * while tiles are on, so it spans that tile alone: one line of the workspace's name, its status (a
 * seam that shows nothing yet), the Party button, ⋯ (Open Party, Copy link) and × (closes and
 * saves the layout). The header shows nothing story-specific, and has no minimize or maximize.
 *
 * It is the `workspace-header` F6 stop, between the nav and the tiles: with several workspace
 * tiles, the focused one's header, else the active workspace's. As it narrows the name truncates
 * first; Party, ⋯ and × never drop.
 *
 * A nested workspace also starts with the breadcrumb (`workspace-breadcrumb.tsx`), which folds its
 * middle crumbs before it takes more than 40% of the row.
 */
import { MoreHorizontal, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { InfoTip } from "@/components/ui/tooltip";
import { useInboxSessionsStore } from "@/features/inbox/hooks/use-inbox-sessions";
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import { DimmedMenuItem } from "@/shared/components/dimmed-menu-item";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";

import { useStoryFacts } from "../hooks/use-story-facts";
import { useActiveWorkspaceId } from "../lib/cli-workspace/store/terminal-selectors";
import { closeAndKeepInApp } from "../lib/story-workspace-app";
import { agentsClosingEnds, isMergedStage, type CloseAndKeepResult } from "../lib/close-and-keep";
import { partyReason, partyTarget } from "../lib/party-member";
import { openPartyChat } from "../lib/open-party-tab";
import { WorkspacePartyButton } from "./workspace-party-button";
import { useBreadcrumb, WorkspaceBreadcrumb, type Breadcrumb } from "./workspace-breadcrumb";

/** The header's row. */
const HEADER_ROW = "h-8 min-w-0 shrink-0 border-b border-border";

/** The header of the workspace `workspaceId`, for its tile's frame: a story's, or, for one that is
 *  nested or has child workspaces, the breadcrumb alone. Any other workspace has none: the top
 *  row's active pill names it, and its room's Party chat opens with ⌥⌘G, as a Party tab in the
 *  tiles. Only one header is the `workspace-header` F6 stop: the focused workspace tile's
 *  (`focusedWorkspace`, null while no workspace tile holds focus) when it has a header, else the
 *  active workspace's. */
export function StoryWorkspaceHeader({
  teamKey,
  workspaceId,
  focusedWorkspace = null,
}: {
  teamKey: string | null;
  workspaceId: string;
  focusedWorkspace?: string | null;
}) {
  const landmark = useIsHeaderStop(teamKey, workspaceId, focusedWorkspace);
  const workspace = useViewerStore((s) =>
    teamKey ? s.workspaces[teamKey]?.find((w) => w.id === workspaceId) : undefined,
  );
  const breadcrumb = useBreadcrumb(teamKey, workspaceId);
  if (teamKey && workspace?.kind === "story" && workspace.storyId) {
    return (
      <WorkspaceHeader
        teamKey={teamKey}
        workspace={workspace}
        storyId={workspace.storyId}
        landmark={landmark}
      />
    );
  }
  if (teamKey && breadcrumb) {
    return (
      <BreadcrumbHeader
        teamKey={teamKey}
        workspaceId={workspaceId}
        breadcrumb={breadcrumb}
        landmark={landmark}
      />
    );
  }
  return null;
}

/** Whether the header of `workspaceId` is the F6 stop: the focused workspace tile's when that has a
 *  header, else the active workspace's. */
function useIsHeaderStop(
  teamKey: string | null,
  workspaceId: string,
  focusedWorkspace: string | null,
): boolean {
  const activeId = useActiveWorkspaceId(teamKey ?? "");
  const focused = useViewerStore((s) =>
    teamKey && focusedWorkspace
      ? s.workspaces[teamKey]?.find((w) => w.id === focusedWorkspace)
      : undefined,
  );
  const focusedCrumb = useBreadcrumb(teamKey, focusedWorkspace ?? undefined);
  const focusedHeaded = (focused?.kind === "story" && !!focused.storyId) || !!focusedCrumb;
  return focusedHeaded ? focusedWorkspace === workspaceId : activeId === workspaceId;
}

/** A nested workspace's header: the breadcrumb alone. */
function BreadcrumbHeader({
  teamKey,
  workspaceId,
  breadcrumb,
  landmark,
}: {
  teamKey: string;
  workspaceId: string;
  breadcrumb: Breadcrumb;
  landmark: boolean;
}) {
  const landmarkRef = useLandmark("workspace-header", landmark);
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

/** Where the workspace's own `status` field will show. It reads nothing yet and renders nothing:
 *  the field comes with the workspace metadata slice, and this is the one place it plugs in. */
function WorkspaceStatus(_props: { teamKey: string; workspace: Workspace }): null {
  return null;
}

const CONTROL = "shrink-0 rounded p-1 hover:bg-muted";

export function WorkspaceHeader({
  teamKey,
  workspace,
  storyId,
  landmark = true,
}: {
  teamKey: string;
  workspace: Workspace;
  storyId: string;
  landmark?: boolean;
}) {
  const landmarkRef = useLandmark("workspace-header", landmark);
  const breadcrumb = useBreadcrumb(teamKey, workspace.id);
  // Read again when the file changes; the name falls back to the id until it loads.
  const facts = useStoryFacts(workspace.storyFilePath, workspace.storyStatus);
  const name = facts.title ?? workspace.storyTitle ?? storyId;
  const merged = isMergedStage(facts.stage);
  // The Party tab's room is the workspace's own, never the lead's binding.
  const room = chatIdForWorkspace(workspace);
  return (
    <div
      ref={landmarkRef}
      role="toolbar"
      aria-label="Workspace header"
      data-testid="workspace-header"
      className={`${HEADER_ROW} flex items-center gap-1 overflow-hidden px-2 text-xs`}
    >
      {breadcrumb && (
        <WorkspaceBreadcrumb
          teamKey={teamKey}
          workspaceId={workspace.id}
          breadcrumb={breadcrumb}
          cap={0.4}
        />
      )}
      <span
        className="min-w-0 shrink truncate font-medium"
        data-testid="workspace-header-name"
        title={name}
      >
        {name}
      </span>
      <WorkspaceStatus teamKey={teamKey} workspace={workspace} />
      <span className="ml-auto" />
      {room && <WorkspacePartyButton teamKey={teamKey} storyId={storyId} room={room} />}
      <HeaderMenu teamKey={teamKey} workspace={workspace} />
      <HeaderClose teamKey={teamKey} workspaceId={workspace.id} storyId={storyId} merged={merged} />
    </div>
  );
}

/** ⋯: Open Party and Copy link. */
function HeaderMenu({ teamKey, workspace }: { teamKey: string; workspace: Workspace }) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="More"
          data-testid="workspace-header-more"
          className={CONTROL}
        >
          <MoreHorizontal className="size-4" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {open && <PartyChatItem teamKey={teamKey} workspace={workspace} />}
        <DropdownMenuItem
          data-testid="workspace-header-copy-link"
          onSelect={() => {
            navigator.clipboard
              ?.writeText(workspace.storyFilePath ?? workspace.storyId ?? workspace.id)
              .catch(() => {
                /* clipboard unavailable */
              });
          }}
        >
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "Open Party": the workspace's room as a Party tab, as the header's Party button and ⌥⌘G open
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
      Open Party
      {keystroke && <DropdownMenuShortcut>{keystroke}</DropdownMenuShortcut>}
    </DimmedMenuItem>
  );
}

/**
 * ×: closes the workspace and saves its layout; nothing is deleted. Before the story merges, or
 * for a workspace that is not a story's, it asks nothing and the agents keep running. After the
 * merge a small confirm lists the agents closing ends. A working agent is never ended silently:
 * the confirm offers "Close when done" (closes once none is working), "End now" and "Cancel".
 */
function HeaderClose({
  teamKey,
  workspaceId,
  storyId,
  merged,
}: {
  teamKey: string;
  workspaceId: string;
  storyId: string;
  merged: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [refused, setRefused] = useState<Extract<CloseAndKeepResult, { closed: false }> | null>(
    null,
  );
  const [waiting, setWaiting] = useState(false);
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
    const result = await closeAndKeepInApp(teamKey, workspaceId, storyId, { merged, endBusy });
    setRefused(result.closed ? null : result);
    if (result.closed) setOpen(false);
  };
  useEffect(() => {
    if (!waiting || busyNow) return;
    setWaiting(false);
    void close(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closes once, when the wait ends
  }, [waiting, busyNow]);
  const cancel = () => {
    setWaiting(false);
    setRefused(null);
    setOpen(false);
  };
  const button = (
    <button
      type="button"
      data-testid="workspace-header-close"
      aria-label="Close"
      className={CONTROL}
      onClick={merged ? undefined : () => void close(false)}
    >
      <X size={12} />
    </button>
  );
  if (!merged)
    return (
      <InfoTip label="Close · saves the layout" side="bottom">
        {button}
      </InfoTip>
    );
  const names = busy?.map((b) => b.name).join(", ");
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setOpen(true);
        else cancel();
      }}
    >
      <InfoTip label="Close · saves the layout" side="bottom">
        <PopoverTrigger asChild>{button}</PopoverTrigger>
      </InfoTip>
      <PopoverContent
        align="end"
        className="flex w-72 flex-col gap-2 p-3 text-xs"
        data-testid="workspace-header-close-confirm"
      >
        {busy ? (
          <p>{names} is still working.</p>
        ) : (
          <p>
            Close {storyId}?{ending.length > 0 && ` This ends ${ending.join(", ")}.`} The layout is
            saved.
          </p>
        )}
        {refused && refused.reason !== "busyAgent" && (
          <p role="status" className="text-destructive" data-testid="workspace-header-close-error">
            {closeRefusalText(refused)}
          </p>
        )}
        <div className="flex justify-end gap-1">
          {busy ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={waiting}
                onClick={() => setWaiting(true)}
              >
                Close when done
              </Button>
              <Button size="sm" variant="outline" onClick={() => void close(true)}>
                End now
              </Button>
            </>
          ) : (
            <Button size="sm" variant="outline" onClick={() => void close(false)}>
              Close
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </PopoverContent>
    </Popover>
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
