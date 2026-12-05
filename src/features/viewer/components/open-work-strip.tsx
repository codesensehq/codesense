// SPDX-License-Identifier: MIT
/**
 * The open-work strip, which takes the workspace tray's place while tiles are on: one chip per
 * open item, so moving between them is one key.
 *
 * - The stories and scratches come first, in their slots: ⌘N opens slot N, a closed item leaves
 *   its slot empty ("⌘‹n› empty") until the next item opened takes it, and a reopened window
 *   numbers from 1 (`strip-slots-store`). Past nine they fold into "+N", a menu.
 * - Then the team's groups, each by its whole name and its ⌃⌘ key, and last "⌘\ CLI", which
 *   shows or hides the CLI. The group menu sits at the right end. A satellite window's strip
 *   holds its one workspace and nothing else.
 * - A chip's marks are words in its name ("431, ⌘1, needs you"): needs you is the needs-you set
 *   narrowed to the item, as the item's header and nav row read it; busy is its crew working;
 *   done is its story's stage. Nothing stores done or closed.
 * - A chip's × (or Delete) closes the item's tiles and keeps its agents running.
 *
 * Each chip reads its own label and stage, and the strip hands it only what it shows, so a mark
 * changing on one item draws that chip again and no other. The strip is the window's `strip` F6
 * stop.
 */
import { BookOpen, ChevronDown, Layers, PenLine, Plus, Terminal, X } from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  SWITCH_SEGMENT,
  SWITCH_SEGMENT_OFF,
  SWITCH_SEGMENT_ON,
  SWITCH_TRACK,
} from "@/features/workspaces-nav/components/left-nav-toggle";
import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";
import { RIGHT_AREA } from "@/features/shell/lib/right-area";
import { useSlotAreas } from "@/features/shell/slots/slot-areas";
import { StatusMark } from "@/shared/components/status-mark";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { isForemanWorkspaceId } from "@/shared/lib/foreman-workspace";
import { startDragging } from "@/shared/lib/titlebar";
import { SHORTCUT_ACTIONS } from "@/shared/lib/shortcuts/registry";
import type { MarkCounts } from "@/shared/lib/status-mark";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { withErrorToast } from "@/shared/lib/with-error-toast";
import { workspaceKey } from "@/shared/lib/workspace-key";
import { useNamedWorkspaces } from "@/shared/stores/named-workspaces";
import { shownGroupsOf, useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";

import { teamPlace, useWaitingItems } from "../hooks/use-waiting-set";
import { useJumpKeyText } from "../hooks/use-shortcut-text";
import { useStoryFacts } from "../hooks/use-story-facts";
import { useWorkspaceCrews } from "../hooks/use-workspace-crews";
import {
  useBottomSlot,
  useOpensInBottom,
  useTeamTerminalTabs,
} from "../lib/cli-workspace/store/terminal-selectors";
import { isMergedStage } from "../lib/close-and-keep";
import { activateAndFocusTrayWorkspace } from "../lib/focus-cascade";
import { closeNamedWorkspaceTile, newNamedWorkspace } from "../lib/named-workspaces-app";
import { newWorkspaceLabel } from "../lib/terminal-column";
import { GROUP_KEY_COUNT, leaveGroupFor, shownGroupIdIn, switchToGroup } from "../lib/group-menu";
import { closeAndKeepInApp } from "../lib/story-workspace-app";
import { useTeamSurfaceStore, useTreeStoryStatus } from "../lib/team-surface-store";
import { hideWorkspace } from "../lib/terminal-close";
import { overflowLabel } from "../lib/tile-chrome-fit";
import { foldToFit } from "../lib/top-row-fold";
import type { WorkspaceGroup } from "../lib/workspace-groups";
import { storyNeeds, type NeedsYouRow } from "../lib/workspace-header-model";
import { publishStripOrder, syncStripSlots } from "../stores/strip-slots-store";
import { GroupMenuButton, useGroupKeyText } from "./group-menu-button";
import { usePillLabel } from "./workspace-pill";

/** How many slots carry a ⌘ number, one per `viewer.jump-workspace-N`; the rest fold into "+N". */
export const NUMBERED = SHORTCUT_ACTIONS.filter((a) =>
  /^viewer\.jump-workspace-\d+$/.test(a.id),
).length;

/** Whether any agent inside is working, whatever the crew's roll-up mark shows. */
const anyWorking = (counts: MarkCounts | undefined) =>
  (counts?.thinking ?? 0) + (counts?.tool ?? 0) > 0;

export const CHIP_CLASS =
  "flex h-6 min-w-0 max-w-[14rem] items-center gap-1 rounded px-1.5 hover:bg-accent/40 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent";

/** A pill in the title bar: a segment of the nav switch's track, text only. */
export const SEGMENT_CLASS = cn(
  "flex min-w-0 items-center gap-1 whitespace-nowrap px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  SWITCH_SEGMENT,
);

export interface OpenWorkStripProps {
  teamKey: string;
  /** A satellite window's strip: its one workspace, selected. */
  satellite?: boolean;
  /** A control pinned to the strip's left end (the Agents control). */
  leading?: ReactNode;
  /** Controls pinned to the strip's right end (the CLI's, in the pane). */
  trailing?: ReactNode;
  /** Main's workspace pills in the title bar: the items as a segmented group, text only, that
   *  folds into "+N" from what fits in its cell. */
  topRow?: boolean;
}

/** Closes `ws`'s tiles and keeps its agents: a story's workspace closes and keeps its
 *  arrangement, a named one that was never saved asks Save / Discard / Cancel first, any other
 *  hides with its terminals running. Tiles on only. */
export async function closeChip(teamKey: string, ws: Workspace): Promise<void> {
  if (!(await tilesEnabled())) return;
  if (ws.kind === "story" && ws.storyId) await closeAndKeepInApp(teamKey, ws.id, ws.storyId);
  else if (ws.kind === "named") await closeNamedWorkspaceTile(teamKey, ws.id);
  else hideWorkspace(teamKey, ws.id);
}

/** Whether `ws` is a named workspace that was never saved: its chip marks it. */
export function useUnsaved(ws: Workspace): boolean {
  const rows = useNamedWorkspaces();
  return ws.kind === "named" && rows.find((r) => r.id === ws.id)?.saved === false;
}

/** An accessible name as a chip builds it: its words joined with ", ", the false ones left out. */
export function joinName(...words: Array<string | false | null | undefined>): string {
  return words.filter(Boolean).join(", ");
}

/** A workspace's name as its chip draws it: a never-saved one gets a pen (unless `pen` is off, for
 *  a text-only pill) and italics. */
export function UnsavedName({
  label,
  unsaved,
  pen = true,
}: {
  label: string;
  unsaved: boolean;
  pen?: boolean;
}) {
  return (
    <>
      {unsaved && pen && (
        <PenLine
          aria-hidden
          size={10}
          className="shrink-0 text-warning-ink"
          data-strip-unsaved=""
        />
      )}
      <span className={unsaved ? "truncate italic" : "truncate"}>{label}</span>
    </>
  );
}

/** ⌘N's key text for slot `n` (1-based), or "" with no slot. */
function useSlotKey(n: number | null): string {
  const text = useJumpKeyText(n ?? 0);
  return n !== null ? text : "";
}

/** Whether the set holds an item about `ws`: a story's items are those about its sessions (as
 *  its header reads them), any other's those about the sessions in its tabs. */
function needsOf(
  ws: Workspace,
  items: readonly NeedsYouRow[],
  sessions: Parameters<typeof storyNeeds>[1],
  tabSessions: ReadonlySet<string>,
): boolean {
  if (items.length === 0) return false;
  if (ws.kind === "story" && ws.storyId) return storyNeeds(items, sessions, ws.storyId).length > 0;
  return items.some((item) => tabSessions.has(item.session));
}

export function OpenWorkStrip({
  teamKey,
  satellite = false,
  leading,
  trailing,
  topRow = false,
}: OpenWorkStripProps) {
  // F6 enters the strip at the bottom slot's label, when it leads the row.
  const landmarkRef = useLandmark("strip", true, "[data-slot-label]");
  const bottomSlot = useBottomSlot();
  const workspaces = useTeamWorkspaces(teamKey);
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  const groups = useViewerStore((s) => shownGroupsOf(s, teamKey));

  // The numbered items: every open workspace, in open order, each in its slot.
  const openIds = useMemo(() => workspaces.map((ws) => ws.id), [workspaces]);
  const slots = useMemo(
    () => (satellite ? openIds.slice(0, 1) : syncStripSlots(teamKey, openIds)),
    [satellite, teamKey, openIds],
  );
  useEffect(() => {
    if (!satellite) void publishStripOrder(teamKey, slots);
  }, [satellite, teamKey, slots]);
  const byId = useMemo(() => new Map(workspaces.map((ws) => [ws.id, ws])), [workspaces]);

  // The marks: one read of the set and the crews for the strip, handed to each chip as booleans.
  useWatchInboxSessions();
  const items = useWaitingItems(teamPlace(teamKey)) ?? [];
  const sessions = useInboxSessionsStore((s) => s.sessions);
  const tabs = useTeamTerminalTabs(teamKey);
  const crews = useWorkspaceCrews(teamKey);
  const marks = (ws: Workspace) => ({
    needs: needsOf(ws, items, sessions, new Set((tabs?.[ws.id] ?? []).map((t) => t.sessionId))),
    busy: anyWorking(crews.get(ws.id)?.counts),
  });

  const shown = slots.slice(0, NUMBERED);
  const folded = slots
    .slice(NUMBERED)
    .flatMap((id) => (id !== null && byId.has(id) ? [byId.get(id)!] : []));

  if (topRow) {
    return (
      <nav
        ref={landmarkRef}
        aria-label="Open work"
        data-testid="open-work-strip"
        data-top-row=""
        className="flex h-10 min-w-0 flex-1 items-center gap-1 overflow-hidden px-1.5 text-xs"
        // Its empty space is the title bar's: it drags the window, as the rest of the row does.
        onMouseDown={startDragging}
      >
        {leading}
        <TopRowPills
          teamKey={teamKey}
          slots={shown}
          byId={byId}
          activeId={activeId}
          groups={groups}
          pastNumbered={folded}
          marks={marks}
          after={bottomSlot ? <NewWorkspaceButton teamKey={teamKey} /> : null}
        />
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <GroupMenuButton teamKey={teamKey} />
          {trailing}
        </span>
      </nav>
    );
  }

  return (
    <nav
      ref={landmarkRef}
      aria-label="Open work"
      data-testid="open-work-strip"
      className="flex h-8 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-t border-border bg-muted/30 px-1 text-xs"
    >
      {leading}
      {shown.map((id, i) => {
        const ws = id === null ? undefined : byId.get(id);
        if (!ws) return <EmptySlot key={`empty-${i + 1}`} n={i + 1} />;
        return (
          <StripChip
            key={ws.id}
            teamKey={teamKey}
            workspace={ws}
            slot={satellite ? null : i + 1}
            active={satellite || ws.id === activeId}
            {...marks(ws)}
          />
        );
      })}
      {!satellite &&
        groups.map((group, i) => (
          <GroupChip
            key={group.id}
            teamKey={teamKey}
            group={group}
            n={i < GROUP_KEY_COUNT ? i + 1 : null}
          />
        ))}
      {!satellite && folded.length > 0 && (
        <MoreMenu teamKey={teamKey} rows={folded.map((ws) => ({ key: ws.id, ws }))} />
      )}
      {(!satellite || trailing) && (
        <span className="ml-auto flex items-center gap-1">
          {!satellite && bottomSlot && <NewWorkspaceButton teamKey={teamKey} />}
          {!satellite && <GroupMenuButton teamKey={teamKey} />}
          {trailing}
        </span>
      )}
    </nav>
  );
}

interface StripChipProps {
  teamKey: string;
  workspace: Workspace;
  /** Its slot's number, or null on a satellite's strip. */
  slot: number | null;
  active: boolean;
  needs: boolean;
  busy: boolean;
  /** A tab of the title bar's segmented group: text only, its key and marks in its name. */
  segment?: boolean;
}

/** A numbered item's chip: a button named with its key and marks, and its ×. */
const StripChip = memo(function StripChip({
  teamKey,
  workspace,
  slot,
  active,
  needs,
  busy,
  segment = false,
}: StripChipProps) {
  const label = usePillLabel(workspace);
  const unsaved = useUnsaved(workspace);
  const key = useSlotKey(slot);
  // The stage the team's tree lists, so a story merging while its chip shows marks it done and
  // other stories' changes don't redraw it. A story the tree doesn't list is read from its file,
  // again on each new tree.
  const path = workspace.kind === "story" ? workspace.storyFilePath : undefined;
  const listed = useTreeStoryStatus(teamKey, path);
  const unlisted = listed === undefined ? path : undefined;
  const tree = useTeamSurfaceStore((s) => (unlisted ? (s.trees[teamKey] ?? null) : null));
  const facts = useStoryFacts(unlisted, tree);
  const done = isMergedStage(listed !== undefined ? listed : facts.stage);
  // Shown in the right slot: a mark, not a control; the chip's click focuses right.
  const inRight = useSlotAreas((s) => s.bindings[RIGHT_AREA] === workspaceKey(teamKey, workspace));
  const name = joinName(
    label,
    unsaved && "unsaved",
    inRight && "shown in the right slot",
    key,
    needs && "needs you",
    busy && "busy",
    done && "done",
  );
  // The selected chip's fill is too dark for muted text, so its hints keep the chip's colour.
  const quiet = active ? "" : "text-muted-foreground";
  // The Foreman workspace stays open: its chip has no close.
  const stays = isForemanWorkspaceId(workspace.id);
  const onKeyDown = (event: KeyboardEvent) => {
    if (stays || (event.key !== "Delete" && event.key !== "Backspace")) return;
    event.preventDefault();
    void closeChip(teamKey, workspace);
  };
  const select = () => {
    leaveGroupFor(teamKey, workspace.id);
    activateAndFocusTrayWorkspace(teamKey, workspace.id);
  };
  if (segment) {
    return (
      <span
        role="presentation"
        data-strip-item="chip"
        data-strip-label={label}
        className={cn(
          "group relative flex items-center",
          // The active pill gives way last, truncating to its floor; the others fold instead.
          active ? "min-w-[72px] shrink" : "shrink-0",
        )}
      >
        <button
          type="button"
          role="tab"
          data-strip-chip={workspace.id}
          aria-selected={active}
          aria-label={name}
          title={name}
          className={cn(
            SEGMENT_CLASS,
            "w-full",
            !stays && "pr-5",
            active ? SWITCH_SEGMENT_ON : SWITCH_SEGMENT_OFF,
          )}
          onClick={select}
          onKeyDown={onKeyDown}
        >
          <span data-fit-text="" className="min-w-0 truncate">
            <UnsavedName label={label} unsaved={unsaved} pen={false} />
          </span>
          {needs && <StatusMark mark="question" size="sm" />}
        </button>
        {!stays && (
          <button
            type="button"
            aria-hidden
            tabIndex={-1}
            title={`Close ${label}: its agents keep running`}
            data-strip-close=""
            className="absolute right-0.5 flex h-4 w-4 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:text-foreground"
            onClick={() => void closeChip(teamKey, workspace)}
          >
            <X size={10} aria-hidden />
          </button>
        )}
      </span>
    );
  }
  return (
    <span
      data-strip-item="chip"
      data-strip-label={label}
      className={`flex min-w-0 items-center rounded ${active ? "cs-workspace-card-selected" : ""}`}
    >
      <button
        type="button"
        data-strip-chip={workspace.id}
        aria-label={name}
        aria-current={active ? "page" : undefined}
        title={name}
        className={CHIP_CLASS}
        onClick={select}
        onKeyDown={onKeyDown}
      >
        {key && (
          <span aria-hidden data-strip-key="" className={`${quiet} tabular-nums`}>
            {key}
          </span>
        )}
        <UnsavedName label={label} unsaved={unsaved} />
        {inRight && (
          <span
            aria-hidden
            data-strip-mark="right"
            title="Shown in the right slot."
            className={quiet}
          >
            Right
          </span>
        )}
        {needs && <StatusMark mark="question" size="sm" />}
        {busy && (
          <span aria-hidden className={quiet}>
            busy
          </span>
        )}
        {done && (
          <span aria-hidden className={quiet}>
            done
          </span>
        )}
      </button>
      {!stays && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Close ${label}`}
          title={`Close ${label}: its agents keep running`}
          className="rounded p-0.5 text-muted-foreground hover:bg-accent/40 hover:text-foreground"
          onClick={() => void closeChip(teamKey, workspace)}
        >
          <X size={10} aria-hidden />
        </button>
      )}
    </span>
  );
});

/** A slot whose item closed: muted, named, and never a focus stop. */
const EmptySlot = memo(function EmptySlot({
  n,
  segment = false,
}: {
  n: number;
  segment?: boolean;
}) {
  const key = useSlotKey(n);
  return (
    <span
      data-strip-item="empty"
      data-strip-label={String(n)}
      className={cn(
        "flex shrink-0 items-center text-muted-foreground/60",
        segment ? cn(SWITCH_SEGMENT, "px-2") : "h-6 px-1.5",
      )}
    >
      <span aria-hidden>{`${key} empty`}</span>
      <span className="sr-only">{`Slot ${n}, empty`}</span>
    </span>
  );
});

/** A group's chip, by its whole name and its ⌃⌘ key: it shows the group's tiles. */
const GroupChip = memo(function GroupChip({
  teamKey,
  group,
  n,
  segment = false,
}: {
  teamKey: string;
  group: WorkspaceGroup;
  /** Its ⌃⌘ number, or null past the ninth group. */
  n: number | null;
  /** A tab of the title bar's segmented group: text only, its key in its name. */
  segment?: boolean;
}) {
  const key = useGroupKeyText(n);
  const shown = useViewerStore((s) => shownGroupIdIn(s, teamKey) === group.id);
  const name = [group.name, key].filter(Boolean).join(", ");
  if (segment) {
    return (
      <button
        type="button"
        role="tab"
        data-strip-item="group"
        data-strip-label={group.name}
        data-strip-group={group.id}
        aria-label={name}
        aria-selected={shown}
        title={name}
        className={cn(SEGMENT_CLASS, "shrink-0", shown ? SWITCH_SEGMENT_ON : SWITCH_SEGMENT_OFF)}
        onClick={() => void switchToGroup(teamKey, group.id)}
      >
        <span data-fit-text="">{group.name}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      data-strip-item="group"
      data-strip-label={group.name}
      data-strip-group={group.id}
      aria-label={name}
      aria-current={shown ? "page" : undefined}
      className={`${CHIP_CLASS} max-w-none ${shown ? "cs-workspace-card-selected" : ""}`}
      onClick={() => void switchToGroup(teamKey, group.id)}
    >
      <Layers size={12} aria-hidden className="shrink-0" />
      {key && (
        <span
          aria-hidden
          data-group-key=""
          className={`${shown ? "" : "text-muted-foreground"} tabular-nums`}
        >
          {key}
        </span>
      )}
      <span className="whitespace-nowrap">{group.name}</span>
    </button>
  );
});

/** The icon a folded row carries: a story's, or a shell's for any other workspace. */
function RowIcon({ ws }: { ws: Workspace }) {
  if (ws.kind === "story" || ws.kind === "epic") {
    return <BookOpen size={12} aria-hidden data-strip-icon="story" />;
  }
  return <Terminal size={12} aria-hidden data-strip-icon="shell" />;
}

function MoreRow({ teamKey, ws }: { teamKey: string; ws: Workspace }) {
  const label = usePillLabel(ws);
  return (
    <DropdownMenuItem onSelect={() => activateAndFocusTrayWorkspace(teamKey, ws.id)}>
      <RowIcon ws={ws} />
      {label}
    </DropdownMenuItem>
  );
}

/** "+N": the numbered items past nine, as a menu that mounts when it opens. In the title bar
 *  (`segment`) it is "+N ⌄", the track's last segment, outlined at rest, and lists the folded
 *  groups too, each a row that shows it. */
function MoreMenu({
  ref,
  teamKey,
  rows,
  segment = false,
}: {
  ref?: Ref<HTMLButtonElement>;
  teamKey: string;
  rows: readonly FoldedRow[];
  segment?: boolean;
}) {
  const label = overflowLabel(rows.length, ["open item", "open items"]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          ref={ref}
          type="button"
          data-strip-item="more"
          data-strip-label={`+${rows.length}`}
          aria-label={label}
          title={label}
          className={
            segment
              ? cn(
                  SEGMENT_CLASS,
                  SWITCH_SEGMENT_OFF,
                  "shrink-0 gap-0.5 ring-1 ring-border ring-inset data-[state=open]:bg-background",
                )
              : CHIP_CLASS
          }
        >
          {`+${rows.length}`}
          {segment && <ChevronDown size={12} aria-hidden />}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={segment ? "start" : "end"}>
        {rows.map((row) =>
          "ws" in row ? (
            <MoreRow key={row.key} teamKey={teamKey} ws={row.ws} />
          ) : (
            <DropdownMenuItem
              key={row.key}
              onSelect={() => void switchToGroup(teamKey, row.group.id)}
            >
              <Layers size={12} aria-hidden />
              {row.group.name}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** One item of the title bar's group: a workspace's tab, a closed slot, or a group's tab. */
type TopRowItem =
  | { key: string; kind: "chip"; ws: Workspace; n: number }
  | { key: string; kind: "empty"; n: number }
  | { key: string; kind: "group"; group: WorkspaceGroup; n: number | null };

/** A row of "+N"'s menu: a folded workspace, or a folded group. */
type FoldedRow = { key: string; ws: Workspace } | { key: string; group: WorkspaceGroup };

/** What "+N" takes before it is measured: its pill with two digits and its chevron. */
const FOLD_GUESS_PX = 44;

/**
 * Main's workspace pills in the title bar: the strip's items as a tab list, "Workspaces", on the
 * nav switch's track, then "+N" as the track's last segment, then `after` (+ new workspace),
 * which never shrinks. Each item's width is measured as it draws, and the cell's room decides
 * which fit: the active item never folds, the others fold into "+N" last first before any would
 * clip, and the active one truncates to its 72px floor only when nothing else fits beside it.
 * "+N" lists the folded items in tab order, then those past the numbered slots.
 */
function TopRowPills({
  teamKey,
  slots,
  byId,
  activeId,
  groups,
  pastNumbered,
  marks,
  after,
}: {
  teamKey: string;
  slots: readonly (string | null)[];
  byId: ReadonlyMap<string, Workspace>;
  activeId: string | undefined;
  groups: readonly WorkspaceGroup[];
  pastNumbered: readonly Workspace[];
  marks: (ws: Workspace) => { needs: boolean; busy: boolean };
  after: ReactNode;
}) {
  const shownGroup = useViewerStore((s) => shownGroupIdIn(s, teamKey));
  const items: TopRowItem[] = [
    ...slots.map((id, i): TopRowItem => {
      const ws = id === null ? undefined : byId.get(id);
      return ws
        ? { key: ws.id, kind: "chip", ws, n: i + 1 }
        : { key: `empty-${i + 1}`, kind: "empty", n: i + 1 };
    }),
    ...groups.map(
      (group, i): TopRowItem => ({
        key: `group:${group.id}`,
        kind: "group",
        group,
        n: i < GROUP_KEY_COUNT ? i + 1 : null,
      }),
    ),
  ];
  const activeKey = shownGroup ? `group:${shownGroup}` : activeId;

  const laneRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const afterRef = useRef<HTMLSpanElement>(null);
  const foldRef = useRef<HTMLButtonElement>(null);
  // Each item's natural width, kept while it is folded; and the fold's own.
  const widths = useRef(new Map<string, number>());
  const foldWidth = useRef(FOLD_GUESS_PX);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  // Bumped when the cell or a drawn item changes size, so the fit is decided again.
  const [measure, setMeasure] = useState(0);

  const shownItems = items.filter((item) => !folded.has(item.key));
  const itemsKey = items.map((item) => item.key).join("\n");

  useLayoutEffect(() => {
    const list = listRef.current;
    const lane = laneRef.current;
    if (!list || !lane) return;
    const drawn = [...list.children] as HTMLElement[];
    drawn.forEach((el, i) => {
      const item = shownItems[i];
      if (item) widths.current.set(item.key, naturalWidth(el));
    });
    if (foldRef.current) foldWidth.current = naturalWidth(foldRef.current);
    const afterPx = afterRef.current?.getBoundingClientRect().width ?? 0;
    // The lane's gap before `after`, and the track's padding on each side.
    const room = lane.clientWidth - (afterPx > 0 ? afterPx + 4 : 0) - 4;
    const fits = foldToFit({
      widths: items.map((item) => widths.current.get(item.key) ?? null),
      active: items.findIndex((item) => item.key === activeKey),
      room,
      gap: 2,
      foldWidth: foldWidth.current,
    });
    const keep = new Set(fits.map((i) => items[i].key));
    const next = items.filter((item) => !keep.has(item.key)).map((item) => item.key);
    if (next.length !== folded.size || next.some((key) => !folded.has(key))) {
      setFolded(new Set(next));
    }
    // `itemsKey` stands for `items` and `shownItems`, new arrays on every render; `measure` moves
    // when the cell or a drawn item resizes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, activeKey, folded, measure]);

  // A change in the cell's width, or in a drawn item's (its name, its marks), decides again.
  useEffect(() => {
    const lane = laneRef.current;
    const list = listRef.current;
    if (!lane || !list) return;
    const observer = new ResizeObserver(() => setMeasure((n) => n + 1));
    observer.observe(lane);
    for (const el of list.children) observer.observe(el);
    return () => observer.disconnect();
  }, [shownItems.length, measure]);

  const foldedRows: FoldedRow[] = [
    ...items.flatMap((item): FoldedRow[] => {
      if (!folded.has(item.key) || item.kind === "empty") return [];
      return item.kind === "chip"
        ? [{ key: item.key, ws: item.ws }]
        : [{ key: item.key, group: item.group }];
    }),
    ...pastNumbered.map((ws) => ({ key: ws.id, ws })),
  ];

  return (
    <div ref={laneRef} className="flex min-w-0 flex-1 items-center gap-1">
      <div
        data-testid="top-row-workspace-group"
        className={cn("flex min-w-0 items-center", SWITCH_TRACK)}
      >
        <div
          ref={listRef}
          role="tablist"
          aria-label="Workspaces"
          className="flex min-w-0 items-center gap-0.5"
        >
          {shownItems.map((item) =>
            item.kind === "chip" ? (
              <StripChip
                key={item.key}
                teamKey={teamKey}
                workspace={item.ws}
                slot={item.n}
                active={item.key === activeKey}
                segment
                {...marks(item.ws)}
              />
            ) : item.kind === "empty" ? (
              <EmptySlot key={item.key} n={item.n} segment />
            ) : (
              <GroupChip key={item.key} teamKey={teamKey} group={item.group} n={item.n} segment />
            ),
          )}
        </div>
        {foldedRows.length > 0 && (
          <MoreMenu ref={foldRef} teamKey={teamKey} rows={foldedRows} segment />
        )}
      </div>
      {after && (
        <span ref={afterRef} className="flex shrink-0 items-center">
          {after}
        </span>
      )}
    </div>
  );
}

/** An element's width as it would draw with room: its own, plus what its truncated text hides. */
function naturalWidth(el: HTMLElement): number {
  let hidden = 0;
  for (const text of el.querySelectorAll<HTMLElement>("[data-fit-text]")) {
    hidden += Math.max(0, text.scrollWidth - text.clientWidth);
  }
  return el.getBoundingClientRect().width + hidden;
}

/** The strip's + as the bottom slot: a new "Untitled ‹n›" workspace, opened focused in the slot.
 *  The file area's bar leads with it while no workspace is open. */
export function NewWorkspaceButton({ teamKey }: { teamKey: string }) {
  const label = newWorkspaceLabel(useOpensInBottom());
  // One workspace per press: a second click while the first is made does nothing.
  const [making, setMaking] = useState(false);
  const make = () => {
    if (making) return;
    setMaking(true);
    withErrorToast(
      newNamedWorkspace(teamKey).finally(() => setMaking(false)),
      "Couldn't make a workspace: ",
    );
  };
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          aria-disabled={making || undefined}
          data-testid="strip-new-workspace"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={make}
        >
          <Plus aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}
