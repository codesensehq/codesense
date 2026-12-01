// SPDX-License-Identifier: MIT
/**
 * The open-work strip, which takes the workspace tray's place while tiles are on: one chip per
 * open item, so moving between them is one key.
 *
 * - The stories and scratches come first, in their slots: ⌘N opens slot N, a closed item leaves
 *   its slot empty ("⌘‹n› empty") until the next item opened takes it, and a reopened window
 *   numbers from 1 (`strip-slots-store`). Past nine they fold into "+N", a menu.
 * - Then the team's groups, each by its whole name, and last "⌘\ CLI", which shows or hides the
 *   CLI. A satellite window's strip holds its one workspace and nothing else.
 * - A chip's marks are words in its name ("431, ⌘1, needs you"): needs you is the needs-you set
 *   narrowed to the item, as the item's header and nav row read it; busy is its crew working;
 *   done is its story's stage. Nothing stores done or closed.
 * - A chip's × (or Delete) closes the item's tiles and keeps its agents running.
 *
 * Each chip reads its own label and stage, and the strip hands it only what it shows, so a mark
 * changing on one item draws that chip again and no other. The strip is the window's `strip` F6
 * stop.
 */
import { BookOpen, Layers, Terminal, X } from "lucide-react";
import { memo, useEffect, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";
import { StatusMark } from "@/shared/components/status-mark";
import { useTeamWorkspaces } from "@/shared/hooks/use-team-workspaces";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useViewerStore, type Workspace } from "@/shared/stores/viewer-store";
import { useLandmark } from "@/shared/tiling/landmarks";
import { readFile } from "@/tauri/commands";

import { teamPlace, useWaitingItems } from "../hooks/use-waiting-set";
import { useWorkspaceCrews } from "../hooks/use-workspace-crews";
import { useTeamTerminalTabs } from "../lib/cli-workspace/store/terminal-selectors";
import { isMergedStage } from "../lib/close-and-keep";
import {
  activateAndFocusTrayWorkspace,
  revealOrToggleTerminal,
  selectAndResumeEpicRail,
} from "../lib/focus-cascade";
import { storySummary } from "../lib/story-summary";
import { closeAndKeepInApp } from "../lib/story-workspace-app";
import { hideWorkspace } from "../lib/terminal-close";
import { customRailKey, type WorkspaceGroup } from "../lib/workspace-groups";
import { storyNeeds, type NeedsYouRow } from "../lib/workspace-header-model";
import { publishStripOrder, syncStripSlots } from "../stores/strip-slots-store";
import { usePillLabel } from "./workspace-pill";

/** How many slots carry a ⌘ number; the rest fold into "+N". */
const NUMBERED = 9;

/** The crew marks that read as busy. */
const BUSY_MARKS = new Set(["thinking", "tool"]);

const NO_GROUPS: readonly WorkspaceGroup[] = [];

const CHIP_CLASS =
  "flex h-6 min-w-0 max-w-[14rem] items-center gap-1 rounded px-1.5 hover:bg-accent/40 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent";

export interface OpenWorkStripProps {
  teamKey: string;
  /** A satellite window's strip: its one workspace, selected, and no CLI chip. */
  satellite?: boolean;
  /** A control pinned to the strip's left end (the Agents control). */
  leading?: ReactNode;
  /** Controls pinned to the strip's right end (the CLI's, in the pane). */
  trailing?: ReactNode;
}

/** Closes `ws`'s tiles and keeps its agents: a story's workspace closes and keeps its
 *  arrangement, any other hides with its terminals running. Tiles on only. */
async function closeChip(teamKey: string, ws: Workspace): Promise<void> {
  if (!(await tilesEnabled())) return;
  if (ws.kind === "story" && ws.storyId) await closeAndKeepInApp(teamKey, ws.id, ws.storyId);
  else hideWorkspace(teamKey, ws.id);
}

/** An action's key as this platform shows it, or "" for none (or one that no longer parses). */
function useKeyText(actionId: string): string {
  const binding = useEffectiveShortcut(actionId);
  try {
    return formatKeystrokeDisplay(binding);
  } catch {
    return "";
  }
}

/** ⌘N's key text for slot `n` (1-based), or "" past nine or with no slot. */
function useSlotKey(n: number | null): string {
  const text = useKeyText(n !== null && n <= NUMBERED ? `viewer.jump-workspace-${n}` : "");
  return n !== null && n <= NUMBERED ? text : "";
}

/** Whether the story file at `path` reads done (merged), read again when the path changes. */
function useStoryDone(path: string | undefined): boolean {
  const [read, setRead] = useState<{ path: string; done: boolean } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    readFile(path)
      .then((text) => {
        if (live) setRead({ path, done: isMergedStage(storySummary(text).stage) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path]);
  return read !== null && read.path === path && read.done;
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
}: OpenWorkStripProps) {
  const landmarkRef = useLandmark("strip");
  const workspaces = useTeamWorkspaces(teamKey);
  const activeId = useViewerStore((s) => s.activeWorkspace[teamKey]);
  const groups = useViewerStore((s) => s.customGroupsByTeam[teamKey]) ?? NO_GROUPS;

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
    busy: BUSY_MARKS.has(crews.get(ws.id)?.mark ?? ""),
  });

  const shown = slots.slice(0, NUMBERED);
  const folded = slots
    .slice(NUMBERED)
    .flatMap((id) => (id !== null && byId.has(id) ? [byId.get(id)!] : []));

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
        groups.map((group) => (
          <GroupChip key={group.id} teamKey={teamKey} group={group} workspaces={workspaces} />
        ))}
      {!satellite && folded.length > 0 && <MoreMenu teamKey={teamKey} items={folded} />}
      {!satellite && <CliChip teamKey={teamKey} />}
      {trailing && <span className="ml-auto flex items-center">{trailing}</span>}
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
}

/** A numbered item's chip: a button named with its key and marks, and its ×. */
const StripChip = memo(function StripChip({
  teamKey,
  workspace,
  slot,
  active,
  needs,
  busy,
}: StripChipProps) {
  const label = usePillLabel(workspace);
  const key = useSlotKey(slot);
  const done = useStoryDone(workspace.kind === "story" ? workspace.storyFilePath : undefined);
  const name = [label, key, needs && "needs you", busy && "busy", done && "done"]
    .filter(Boolean)
    .join(", ");
  // The selected chip's fill is too dark for muted text, so its hints keep the chip's colour.
  const quiet = active ? "" : "text-muted-foreground";
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    event.preventDefault();
    void closeChip(teamKey, workspace);
  };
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
        onClick={() => activateAndFocusTrayWorkspace(teamKey, workspace.id)}
        onKeyDown={onKeyDown}
      >
        {needs && <StatusMark mark="question" size="sm" />}
        <span className="truncate">{label}</span>
        {key && (
          <span aria-hidden data-strip-key="" className={`${quiet} tabular-nums`}>
            {key}
          </span>
        )}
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
    </span>
  );
});

/** A slot whose item closed: muted, named, and never a focus stop. */
const EmptySlot = memo(function EmptySlot({ n }: { n: number }) {
  const key = useSlotKey(n);
  return (
    <span
      data-strip-item="empty"
      data-strip-label={String(n)}
      className="flex h-6 shrink-0 items-center px-1.5 text-muted-foreground/60"
    >
      <span aria-hidden>{`${key} empty`}</span>
      <span className="sr-only">{`Slot ${n}, empty`}</span>
    </span>
  );
});

/** A group's chip, by its whole name: it shows the group's last-used workspace. */
const GroupChip = memo(function GroupChip({
  teamKey,
  group,
  workspaces,
}: {
  teamKey: string;
  group: WorkspaceGroup;
  workspaces: readonly Workspace[];
}) {
  const open = () => {
    const members = workspaces.filter((ws) => group.workspaceIds.includes(ws.id));
    const mru = useViewerStore.getState().mruWorkspaceStack[teamKey] ?? [];
    selectAndResumeEpicRail(teamKey, customRailKey(group.id), members, mru);
  };
  return (
    <button
      type="button"
      data-strip-item="group"
      data-strip-label={group.name}
      data-strip-group={group.id}
      className={`${CHIP_CLASS} max-w-none`}
      onClick={open}
    >
      <Layers size={12} aria-hidden className="shrink-0" />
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

/** "+N": the numbered items past nine, as a menu that mounts when it opens. */
function MoreMenu({ teamKey, items }: { teamKey: string; items: readonly Workspace[] }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-strip-item="more"
          data-strip-label={`+${items.length}`}
          aria-label={`${items.length} more open items`}
          className={CHIP_CLASS}
        >
          {`+${items.length}`}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map((ws) => (
          <MoreRow key={ws.id} teamKey={teamKey} ws={ws} />
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** "⌘\ CLI": shows or hides the CLI, there even with no CLI group open. */
function CliChip({ teamKey }: { teamKey: string }) {
  const key = useKeyText("viewer.toggle-terminal");
  return (
    <button
      type="button"
      data-strip-item="cli"
      data-strip-label="CLI"
      className={CHIP_CLASS}
      onClick={() => revealOrToggleTerminal(teamKey)}
    >
      {key ? `${key} CLI` : "CLI"}
    </button>
  );
}
