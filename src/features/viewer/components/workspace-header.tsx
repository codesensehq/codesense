// SPDX-License-Identifier: MIT
/**
 * A workspace's header, drawn at the top of the workspace's own tile (`tile-host-mount.tsx`)
 * while tiles are on, so it spans that tile alone: the group's first chrome level (SV-TW-331).
 * A story's is one line of the workspace's name, its status (a seam that shows nothing yet), ⋯
 * (Open Party, Copy link), – and the one expand / restore (`controls`), and × (closes and saves
 * the layout), with the "◉ Party" chip (`StoryWorkspacePartyButton`) before ⋯: there is no
 * app-wide bar to hold it. Any other workspace's is the plain group header with its label and the
 * same controls, and ⌥⌘G opens its room.
 *
 * It is the `workspace-header` F6 stop, between the nav and the tiles: with several workspace
 * tiles, the focused one's header, else the active workspace's. As it narrows the name truncates
 * first; ⋯, –, the box and × never drop.
 *
 * A nested workspace also starts with the breadcrumb (`workspace-breadcrumb.tsx`), which folds its
 * middle crumbs before it takes more than 40% of the row.
 */
import { MoreHorizontal, X } from "lucide-react";
import { useEffect, useState, type PointerEvent } from "react";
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
import { DimmedMenuItem } from "@/shared/components/dimmed-menu-item";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { hasOverlayTitleBar, startDragging } from "@/shared/lib/titlebar";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";

import { useStoryFacts } from "../hooks/use-story-facts";
import { useWorkspaceLabel } from "../hooks/use-workspace-label";
import { useActiveWorkspaceId } from "../lib/cli-workspace/store/terminal-selectors";
import { closeAndKeepInApp } from "../lib/story-workspace-app";
import { agentsClosingEnds, isMergedStage, type CloseAndKeepResult } from "../lib/close-and-keep";
import { partyReason, partyTarget } from "../lib/party-member";
import { openPartyChat } from "../lib/open-party-tab";
import { closeWorkspace } from "../lib/terminal-close";
import {
  GroupControlButtons,
  GroupDragGrip,
  groupDragDown,
  TileGroupHeader,
  type GroupControls,
} from "./tile-group-header";
import { TileLockBadge } from "./tile-lock-badge";
import { UndoLayoutItem } from "./tile-move-menu";
import { useBreadcrumb, WorkspaceBreadcrumb, type Breadcrumb } from "./workspace-breadcrumb";
import { StoryWorkspacePartyButton } from "./workspace-party-button";

/** The header's row. */
const HEADER_ROW = "h-8 min-w-0 shrink-0 border-b border-border";

/** Starts the tiles' drag of the workspace's whole tile, pressed on its header. */
type DragPress = (e: PointerEvent<HTMLElement>) => void;

/** A header row's pointerdown while it drags its tile: a press that starts the drag is the
 *  header's own, never the drag of a tile around it. */
const dragDownOf = (onDragPress: DragPress | undefined) =>
  onDragPress
    ? groupDragDown((e) => {
        e.stopPropagation();
        onDragPress(e);
      })
    : undefined;

/** The header of the workspace `workspaceId`, for its tile's frame: a story's, or, for one that is
 *  nested or has child workspaces, the breadcrumb with the group's controls, else the plain group
 *  header with the workspace's label. Only one header is the `workspace-header` F6 stop: the
 *  focused workspace tile's (`focusedWorkspace`, null while no workspace tile holds focus), else
 *  the active workspace's. `controls` are the group's – and expand / restore; `onDragPress`, set,
 *  makes the header the drag handle of the workspace's whole tile. */
export function StoryWorkspaceHeader({
  teamKey,
  workspaceId,
  focusedWorkspace = null,
  controls = {},
  naming,
  onDragPress,
}: {
  teamKey: string | null;
  workspaceId: string;
  focusedWorkspace?: string | null;
  controls?: GroupControls;
  /** The tile group's name and its rename, as every group's header has them. */
  naming?: GroupNaming;
  onDragPress?: DragPress;
}) {
  const landmark = useIsHeaderStop(teamKey, workspaceId, focusedWorkspace);
  const workspace = useViewerStore((s) =>
    teamKey ? s.workspaces[teamKey]?.find((w) => w.id === workspaceId) : undefined,
  );
  const breadcrumb = useBreadcrumb(teamKey, workspaceId);
  // The Foreman's workspace is no group to minimize, expand or close: it draws no header.
  if (!teamKey || !workspace || workspace.kind === "root") return null;
  if (workspace.kind === "story" && workspace.storyId) {
    return (
      <WorkspaceHeader
        teamKey={teamKey}
        workspace={workspace}
        storyId={workspace.storyId}
        landmark={landmark}
        controls={controls}
        onDragPress={onDragPress}
      />
    );
  }
  if (breadcrumb) {
    return (
      <BreadcrumbHeader
        teamKey={teamKey}
        workspaceId={workspaceId}
        breadcrumb={breadcrumb}
        landmark={landmark}
        controls={controls}
        onDragPress={onDragPress}
      />
    );
  }
  return (
    <PlainWorkspaceHeader
      teamKey={teamKey}
      workspace={workspace}
      landmark={landmark}
      controls={controls}
      naming={naming}
      onDragPress={onDragPress}
    />
  );
}

/** A tile group's name (null: its default, the workspace's label) and its rename, which answers
 *  why a name is refused. */
export interface GroupNaming {
  name: string | null;
  onRename?: (name: string) => string | null;
  /** A person locked the group: no rename and no × until they unlock it, and a lock badge. */
  locked?: boolean;
}

/** Any other workspace's header: the group header with its group's name (the workspace's label
 *  until renamed, as any group renames), –, the box and ×, which closes the workspace (its tile
 *  goes with it; nothing is deleted). */
function PlainWorkspaceHeader({
  teamKey,
  workspace,
  landmark,
  controls,
  naming,
  onDragPress,
}: {
  teamKey: string;
  workspace: Workspace;
  landmark: boolean;
  controls: GroupControls;
  naming?: GroupNaming;
  onDragPress?: DragPress;
}) {
  const landmarkRef = useLandmark("workspace-header", landmark);
  const label = useWorkspaceLabel(workspace);
  const locked = naming?.locked === true;
  return (
    <TileGroupHeader
      name={naming?.name ?? label}
      onRename={locked ? undefined : naming?.onRename}
      headerRef={landmarkRef}
      testId="workspace-header"
      onClose={locked ? undefined : () => void closeWorkspace(teamKey, workspace.id)}
      closeLabel="Close"
      onDragPress={onDragPress}
      {...controls}
    >
      {locked && <TileLockBadge />}
    </TileGroupHeader>
  );
}

/** Whether the header of `workspaceId` is the F6 stop: the focused workspace tile's, else the
 *  active workspace's. */
function useIsHeaderStop(
  teamKey: string | null,
  workspaceId: string,
  focusedWorkspace: string | null,
): boolean {
  const activeId = useActiveWorkspaceId(teamKey ?? "");
  return focusedWorkspace ? focusedWorkspace === workspaceId : activeId === workspaceId;
}

/** A nested workspace's header: the breadcrumb, then the group's controls. */
function BreadcrumbHeader({
  teamKey,
  workspaceId,
  breadcrumb,
  landmark,
  controls,
  onDragPress,
}: {
  teamKey: string;
  workspaceId: string;
  breadcrumb: Breadcrumb;
  landmark: boolean;
  controls: GroupControls;
  onDragPress?: DragPress;
}) {
  const landmarkRef = useLandmark("workspace-header", landmark);
  return (
    <div
      ref={landmarkRef}
      role="toolbar"
      aria-label="Workspace header"
      data-testid="workspace-header"
      className={`${HEADER_ROW} flex items-center gap-2 overflow-hidden px-2 text-xs`}
      onPointerDown={dragDownOf(onDragPress)}
    >
      {onDragPress && <GroupDragGrip />}
      <WorkspaceBreadcrumb
        teamKey={teamKey}
        workspaceId={workspaceId}
        breadcrumb={breadcrumb}
        cap={1}
      />
      <span className="ml-auto" />
      <GroupControlButtons {...controls} />
    </div>
  );
}

/** Where the workspace's own `status` field will show. It reads nothing yet and renders nothing:
 *  the field comes with the workspace metadata slice, and this is the one place it plugs in. */
function WorkspaceStatus(_props: { teamKey: string; workspace: Workspace }): null {
  return null;
}

const CONTROL = "shrink-0 rounded p-1 hover:bg-muted";

/** The header's empty middle. On macOS, where there is no app-wide bar to drag, it drags the
 *  window (frame 9), never the workspace's tile; elsewhere the OS's own title bar does. */
function WindowDragSpace() {
  const drags = hasOverlayTitleBar();
  return (
    <span
      data-testid="workspace-header-drag-space"
      data-window-drag={drags ? "" : undefined}
      className="ml-auto min-w-2 flex-1 self-stretch"
      onPointerDown={drags ? (e) => e.stopPropagation() : undefined}
      onMouseDown={drags ? startDragging : undefined}
    />
  );
}

export function WorkspaceHeader({
  teamKey,
  workspace,
  storyId,
  landmark = true,
  controls = {},
  onDragPress,
}: {
  teamKey: string;
  workspace: Workspace;
  storyId: string;
  landmark?: boolean;
  controls?: GroupControls;
  onDragPress?: DragPress;
}) {
  const landmarkRef = useLandmark("workspace-header", landmark);
  const breadcrumb = useBreadcrumb(teamKey, workspace.id);
  // Read again when the file changes; the name falls back to the id until it loads.
  const facts = useStoryFacts(workspace.storyFilePath, workspace.storyStatus);
  const name = facts.title ?? workspace.storyTitle ?? storyId;
  const merged = isMergedStage(facts.stage);
  return (
    <div
      ref={landmarkRef}
      role="toolbar"
      aria-label="Workspace header"
      data-testid="workspace-header"
      className={`${HEADER_ROW} flex items-center gap-1 overflow-hidden px-2 text-xs`}
      onPointerDown={dragDownOf(onDragPress)}
    >
      {onDragPress && <GroupDragGrip />}
      {breadcrumb && (
        <WorkspaceBreadcrumb
          teamKey={teamKey}
          workspaceId={workspace.id}
          breadcrumb={breadcrumb}
          cap={0.4}
        />
      )}
      <span
        className={`min-w-0 shrink truncate font-medium${onDragPress ? " cursor-grab" : ""}`}
        data-testid="workspace-header-name"
        title={name}
      >
        {name}
      </span>
      <WorkspaceStatus teamKey={teamKey} workspace={workspace} />
      <WindowDragSpace />
      <StoryWorkspacePartyButton teamKey={teamKey} workspace={workspace} />
      <HeaderMenu teamKey={teamKey} workspace={workspace} />
      <GroupControlButtons {...controls} />
      <HeaderClose teamKey={teamKey} workspaceId={workspace.id} storyId={storyId} merged={merged} />
    </div>
  );
}

/** ⋯: Open Party, Copy link and Undo layout change. */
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
        <UndoLayoutItem teamKey={teamKey} />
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
