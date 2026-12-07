// SPDX-License-Identifier: MIT
/**
 * A story workspace's header, above its tiles while tiles are on: one line of the workspace's
 * name, its status (a seam that shows nothing yet), the Party button, ⋯ (Open Party, Copy link)
 * and the window controls: – minimizes to the strip, □/⧉ maximizes and restores (a double-click
 * on empty header space does too) and × closes and saves the layout. The header shows nothing
 * story-specific.
 *
 * It is the `workspace-header` F6 stop, between the nav and the tiles. As it narrows the name
 * truncates first; Party, ⋯ and the window controls never drop.
 *
 * A nested workspace also starts with the breadcrumb (`workspace-breadcrumb.tsx`), which folds its
 * middle crumbs before it takes more than 40% of the row.
 */
import { Maximize, Minimize, Minus, MoreHorizontal, X } from "lucide-react";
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
import { NO_PARENTS } from "@/features/workspaces-nav/lib/workspace-parents";
import { repoKeyOf } from "@/features/workspaces-nav/lib/workspace-group-migration";
import { chatIdForWorkspace } from "@/features/workspace-chat/lib/workspace-chat-id";
import { DimmedMenuItem } from "@/shared/components/dimmed-menu-item";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import {
  selectForegroundTileRoot,
  useViewerStore,
  type ViewerState,
  type Workspace,
} from "@/shared/stores/viewer-store";
import { tileViewOf, useTileExpand } from "@/shared/stores/tile-expand";
import { useLandmark } from "@/shared/tiling/landmarks";
import { leafWorkspaceIds } from "@/shared/tiling/mosaic-tree";

import { useStoryFacts } from "../hooks/use-story-facts";
import { useActiveWorkspaceId } from "../lib/cli-workspace/store/terminal-selectors";
import { closeAndKeepInApp } from "../lib/story-workspace-app";
import { agentsClosingEnds, isMergedStage, type CloseAndKeepResult } from "../lib/close-and-keep";
import { toggleTileExpand } from "../lib/tile-key-actions";
import { hideWorkspace } from "../lib/terminal-close";
import { partyReason, partyTarget } from "../lib/party-member";
import { openPartyChat } from "../lib/open-party-tab";
import { WorkspacePartyButton } from "./workspace-party-button";
import { useBreadcrumb, WorkspaceBreadcrumb, type Breadcrumb } from "./workspace-breadcrumb";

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
}: {
  teamKey: string;
  workspace: Workspace;
  storyId: string;
}) {
  const landmarkRef = useLandmark("workspace-header");
  const breadcrumb = useBreadcrumb(teamKey, workspace.id);
  // Read again when the file changes; the name falls back to the id until it loads.
  const facts = useStoryFacts(workspace.storyFilePath, workspace.storyStatus);
  const name = facts.title ?? workspace.storyTitle ?? storyId;
  const merged = isMergedStage(facts.stage);
  // The Party tab's room is the workspace's own, never the lead's binding.
  const room = chatIdForWorkspace(workspace);
  // Maximize is the tiles' Expand: this workspace's tile fills the area, and restores.
  const maximized = useTileExpand((s) => tileViewOf(s.byTeam, teamKey)?.cell === workspace.id);
  const toggleMaximize = () => void toggleTileExpand(teamKey, workspace.id);
  return (
    <div
      ref={landmarkRef}
      role="toolbar"
      aria-label="Workspace header"
      data-testid="workspace-header"
      className={`${HEADER_ROW} flex items-center gap-1 overflow-hidden px-2 text-xs`}
      onDoubleClick={(e) => {
        // Empty header space only: not a button, the menu or the breadcrumb.
        if (!(e.target as HTMLElement).closest("button, a, [role=menuitem]")) toggleMaximize();
      }}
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
      <InfoTip label="Minimize · keeps running" side="bottom">
        <button
          type="button"
          data-testid="workspace-header-minimize"
          aria-label="Minimize"
          className={CONTROL}
          onClick={() => hideWorkspace(teamKey, workspace.id)}
        >
          <Minus size={12} />
        </button>
      </InfoTip>
      <InfoTip label={maximized ? "Restore" : "Maximize"} side="bottom">
        <button
          type="button"
          data-testid="workspace-header-maximize"
          aria-label={maximized ? "Restore" : "Maximize"}
          className={CONTROL}
          onClick={toggleMaximize}
        >
          {maximized ? <Minimize size={12} /> : <Maximize size={12} />}
        </button>
      </InfoTip>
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
