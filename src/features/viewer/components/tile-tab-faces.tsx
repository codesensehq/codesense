// SPDX-License-Identifier: MIT
/**
 * Each kind's face in a tile's tab bar: its identity sits on the tab and in the bar, and no kind
 * draws a caption of its own. A story page's only pill is its stage; an HTML file shows its
 * source, its team and its unread badge; a diff puts its worktree picker before ‹ ›, which are
 * always drawn, and keeps Open in Finder and Copy path for the picked worktree in ⋯.
 *
 * Faces are pure: the window reads a tab's data and hands it in.
 */
import { createContext, useContext, type ReactNode } from "react";
import {
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  Lock,
  Monitor,
  PenTool,
  Settings,
  Users,
} from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DocBadge, DocBadgeSeverity } from "@/features/dashboard/components/html-viewer";
import { dashboardRefOfKey } from "@/features/dashboard/lib/dashboard-ref";
import type { SourceRepo } from "@/features/git-sync/lib/source-redline-source";
import { worktreeActions } from "@/features/git-sync/lib/use-story-worktrees";
import { useRoomUnreadForYou } from "@/features/workspace-chat/hooks/use-room-unread-for-you";
import { StageRail } from "@/shared/components/stage-rail";
import { BrowserTabIcon } from "@/features/browser/components/browser-tab-icon";
import { useCopyToClipboard } from "@/shared/hooks/use-copy-to-clipboard";
import { isExcalidrawFile, isImageFile } from "@/features/viewer/lib/tile-doc-file";
import { basename, dirname } from "@/shared/lib/path";
import { resolveVirtualTabTitle } from "@/shared/lib/virtual-viewer-registry";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { pageNameOfKey, tileKindOf, tileRefOfKey } from "@/shared/tiling/tile-kinds";
import { revealPath, type FrameTeam } from "@/tauri/commands";

import { appTileNameOfKey } from "../lib/app-tile-title";
import { terminalTabNameOf } from "../lib/tab-names-by-session";
import { MiddleTruncate } from "./middle-truncate";
import type { TileTab } from "./tile-tab-bar";

/** A story page: its title, with its stage as the only pill. */
export function storyTabFace({
  key,
  storyId,
  title,
  status,
}: {
  key: string;
  storyId: string;
  title?: string | null;
  /** The story's status id; unset while it is read. */
  status?: string | null;
}): TileTab {
  const name = title || storyId;
  return {
    key,
    kind: "story",
    name,
    fullName: title ? `${storyId} ${title}` : storyId,
    badge: status ? <StageRail status={status} size={12} labelled /> : undefined,
  };
}

/** A file in a team's content: its name, its folder muted after it, its path in full; an image
 *  wears the image glyph, an Excalidraw drawing the pen. */
export function fileTabFace({ key, path }: { key: string; path: string }): TileTab {
  return {
    key,
    kind: "file",
    name: basename(path),
    folder: dirname(path) || undefined,
    fullName: path,
    ...(isImageFile(path) ? { icon: <ImageIcon size={12} className="opacity-70" /> } : {}),
    ...(isExcalidrawFile(path) ? { icon: <PenTool size={12} className="opacity-70" /> } : {}),
  };
}

/** An HTML file: its title and where it comes from, its team's chip and its unread badge. */
export function htmlTabFace({
  key,
  name,
  source,
  team,
  badge,
}: {
  key: string;
  name: string;
  /** Where the file comes from: its team's content, a pane folder, a pack. */
  source: string;
  /** Its team, for a file from another team than the one on screen. */
  team?: string | null;
  badge?: DocBadge | null;
}): TileTab {
  const unread = badge && badge.count > 0 ? unreadLabel(badge) : null;
  return {
    key,
    kind: "file",
    name,
    fullName: [`${name} · ${source}`, team, unread].filter(Boolean).join(" · "),
    badge: badge && badge.count > 0 ? <UnreadBadge badge={badge} /> : undefined,
    chip: team ? <TeamChip team={team} /> : undefined,
  };
}

/** A diff: the picked worktree's branch. */
export function diffTabFace({ key, row }: { key: string; row?: DiffWorktreeRow }): TileTab {
  return {
    key,
    kind: "diff",
    name: row ? `Diff ${row.branch || row.id}` : "Diff",
    fullName: row ? `Diff ${worktreeLabel(row)}` : undefined,
  };
}

/** A workspace's Party room: the users glyph in the room's violet, and the person's unread count
 *  in the room, which every surface showing the room shares. */
function partyTabFace({ key, room }: { key: string; room: string }): TileTab {
  return {
    key,
    kind: "party",
    name: "Party",
    fullName: "Party chat",
    icon: <Users size={12} aria-hidden style={{ color: "var(--theme-chat-party-bg)" }} />,
    badge: <PartyUnreadBadge room={room} />,
  };
}

function PartyUnreadBadge({ room }: { room: string }) {
  const unread = useRoomUnreadForYou(room);
  if (unread <= 0) return null;
  return (
    <span
      data-tile-tab-badge=""
      data-party-unread=""
      aria-label={`${unread} unread`}
      className="rounded px-1 text-[0.65rem] font-semibold tabular-nums"
      style={{ background: "var(--theme-chat-party-bg)", color: "var(--theme-chat-party-fg)" }}
    >
      {unread > 99 ? "99+" : unread}
    </span>
  );
}

/** A tab's face from its key, for a tab whose data the window has not read: with the team on
 *  screen, an HTML file from another team shows that team's chip, and with its frame's badge,
 *  its unread count. */
export function tabFaceOfKey(
  key: string,
  seen: { onScreen?: FrameTeam | null; badge?: DocBadge | null } = {},
): TileTab {
  // A key no tab kind reads (a workspace leaf's own id) faces as a terminal does.
  const kind = tileKindOf(key) ?? "shell";
  // An app's tile is named by its app, never by its file, its extension or its folder.
  const app = kind === "file" || kind === "path" || kind === "app" ? appTileNameOfKey(key) : null;
  if (app) return { key, kind, name: app, fullName: app, badge: unreadBadge(seen.badge) };
  switch (kind) {
    case "dashboard": {
      const ref = dashboardRefOfKey(key);
      const owner = ref?.scope === "team" ? ref.team : ref?.org;
      return { key, kind, name: ref?.id ?? key, fullName: ref ? `${ref.id} · ${owner}` : key };
    }
    case "file": {
      const ref = tileRefOfKey(key);
      const { org = "", team = "", path = key } = ref?.kind === "file" ? ref : {};
      const elsewhere =
        !!seen.onScreen && (seen.onScreen.org !== org || seen.onScreen.team !== team);
      return /\.html?$/i.test(path)
        ? htmlTabFace({
            key,
            name: basename(path),
            source: team,
            team: elsewhere ? team : null,
            badge: seen.badge,
          })
        : fileTabFace({ key, path });
    }
    case "path": {
      // A file outside its team's content: its base name, its absolute path in full.
      const ref = tileRefOfKey(key);
      return fileTabFace({ key, path: ref?.kind === "path" ? ref.path : key });
    }
    case "app":
      return { key, kind, name: appTileNameOfKey(key) ?? key };
    case "story":
      return storyTabFace({ key, storyId: key.slice("story-page:".length) });
    case "diff":
      return diffTabFace({ key });
    case "notes": {
      // A note's own tab goes by its title; the older tile that showed any note, by "Notes".
      const id = key.slice("notes:".length);
      const title =
        id === "scratch"
          ? undefined
          : useViewerStore.getState().notes.find((n) => n.id === id)?.title;
      return title
        ? { key, kind, name: title, fullName: `${title} · Notes` }
        : { key, kind, name: "Notes" };
    }
    case "inbox":
      return { key, kind, name: "Inbox", fullName: `Inbox · ${key.slice("inbox:".length)}` };
    case "agent": {
      const [, org = "", agent = key] = /^agent:([^:]+):(.+)$/.exec(key) ?? [];
      const team = agent.slice(0, Math.max(0, agent.indexOf("/")));
      // An agent of another team than the one on screen shows its team's chip.
      const elsewhere =
        !!seen.onScreen && !!team && (seen.onScreen.org !== org || seen.onScreen.team !== team);
      return {
        key,
        kind,
        name: agent.slice(agent.indexOf("/") + 1),
        fullName: org ? `${agent} · ${org}` : agent,
        chip: elsewhere ? <TeamChip team={team} /> : undefined,
      };
    }
    case "shell":
      // The terminal's own name once its tab is known; a bare id may also be a workspace's.
      return { key, kind, name: terminalTabNameOf(key) ?? key };
    case "party":
      return partyTabFace({ key, room: key.slice("party:".length) });
    case "browser":
      // The page's title once it names itself; the window passes it in (`use-cell-tabs`). The
      // page's favicon once known (`browser:favicon`), else a globe.
      return { key, kind, name: "New tab", icon: <BrowserTabIcon tileKey={key} /> };
    case "page": {
      // A page faces as its viewer tab did: the title its registration gives.
      const ref = tileRefOfKey(key);
      const path = ref?.kind === "page" ? ref.path : key;
      const icon = PAGE_ICONS[pageNameOfKey(key) ?? ""];
      return { key, kind, name: resolveVirtualTabTitle(path) ?? path, ...(icon ? { icon } : {}) };
    }
  }
}

/** The icons the file area's pages wear on their tabs: the ones their menu rows show. */
const PAGE_ICONS: Record<string, ReactNode> = {
  agents: <Bot size={12} className="opacity-70" />,
  settings: <Settings size={12} className="opacity-70" />,
  machines: <Monitor size={12} className="opacity-70" />,
};

const SEVERITY_CLASS: Record<DocBadgeSeverity, string> = {
  info: "bg-muted text-muted-foreground",
  warning: "bg-warning-wash text-warning-ink",
  error: "bg-destructive/20 text-destructive",
};

function unreadBadge(badge?: DocBadge | null): ReactNode {
  return badge && badge.count > 0 ? <UnreadBadge badge={badge} /> : undefined;
}

function unreadLabel(badge: DocBadge): string {
  return badge.severity === "info"
    ? `${badge.count} unread`
    : `${badge.count} unread, ${badge.severity}`;
}

function UnreadBadge({ badge }: { badge: DocBadge }) {
  return (
    <span
      data-tile-tab-badge=""
      data-severity={badge.severity}
      aria-hidden
      className={`rounded-full px-1.5 text-[0.65rem] font-medium ${SEVERITY_CLASS[badge.severity]}`}
    >
      {badge.count > 99 ? "99+" : badge.count}
    </span>
  );
}

/** A file tab whose tile shows a private file over the team's: its lock chip, "Private", after
 *  any team chip, and the words in its full name. The chip is short, and the tab clips its
 *  content, so the lock, the name and ✕ never overlap in a narrow tab (SV-TW-331). */
export function withPrivateOverride(face: TileTab): TileTab {
  return {
    ...face,
    fullName: `${face.fullName ?? face.name} · Private override`,
    chip: (
      <>
        {face.chip}
        <span
          aria-hidden
          data-private-override=""
          title="Private override"
          className="ml-1 inline-flex items-center gap-0.5 rounded bg-foreground/5 px-1 text-[0.65rem] text-muted-foreground ring-1 ring-inset ring-border"
        >
          <Lock size={9} />
          Private
        </span>
      </>
    ),
  };
}

function TeamChip({ team }: { team: string }) {
  return (
    <span aria-hidden className="rounded bg-foreground/5 px-1 text-[0.65rem] text-muted-foreground">
      {team}
    </span>
  );
}

/** HTML's identity in the bar: where the file comes from, cut off before the controls. */
export function HtmlSourceIdentity({ source }: { source: string }) {
  return <MiddleTruncate text={source} title={source} aria-label={source} className="min-w-0" />;
}

/** One worktree a story's diff can show, as the story's worktree list gives it. */
export interface DiffWorktreeRow {
  kind: "context" | "source";
  id: string;
  branch: string;
  /** Files changed against main; null while uncounted or its machine is offline. */
  files: number | null;
  path: string;
  /** The machine it is on; unset on this Mac. */
  machine?: string;
  /** The machine's offline state, while it is offline. */
  offline?: string;
  /** Where the diff reads it. */
  repo: SourceRepo;
  /** The ref it is compared against. Unset, the worktree's own base. */
  baseRef?: string;
}

/** A story's worktrees, handed down by the window until the story's own list is read here. */
export const DiffWorktreesContext = createContext<readonly DiffWorktreeRow[]>([]);

export function useDiffWorktrees(): readonly DiffWorktreeRow[] {
  return useContext(DiffWorktreesContext);
}

/** The key of the diff tab that shows `row`. */
export const diffKeyOfRow = (row: Pick<DiffWorktreeRow, "kind" | "id">) =>
  `diff:${row.kind}:${row.id}`;

/** A row as the picker names it: "branch (context)", or "machine, branch" for a machine's. */
function worktreeLabel(row: DiffWorktreeRow): string {
  // A folder no story owns has no branch to name: its folder does.
  const name = row.branch || row.id;
  return row.machine ? `${row.machine}, ${name}` : row.branch ? `${name} (${row.kind})` : name;
}

/** What a row says after its name: its file count, "remote", or its machine's offline state. */
function worktreeNote(row: DiffWorktreeRow): string {
  if (row.offline) return row.offline;
  const count = row.files === null ? null : `${row.files} ${row.files === 1 ? "file" : "files"}`;
  return [count, row.machine ? "remote" : null].filter(Boolean).join(", ");
}

/** The diff's worktree picker: a menu button over the story's worktrees, before ‹ ›. */
export function DiffWorktreePicker({
  rows,
  picked,
  onPick,
}: {
  rows: readonly DiffWorktreeRow[];
  picked?: DiffWorktreeRow;
  onPick(row: DiffWorktreeRow): void;
}) {
  const label = picked ? worktreeLabel(picked) : "Pick a worktree";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Worktree: ${label}`}
          title={picked ? `${label} · ${picked.path}` : label}
          data-tile-diff-picker=""
          className="flex min-w-0 items-center gap-1 rounded px-1.5 text-xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground"
        >
          <MiddleTruncate text={label} className="min-w-0" />
          <ChevronDown size={11} className="flex-shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {rows.map((row) => {
          const note = worktreeNote(row);
          return (
            <DropdownMenuItem
              key={diffKeyOfRow(row)}
              aria-current={row === picked ? "true" : undefined}
              onSelect={() => onPick(row)}
              className="flex items-center justify-between gap-3 text-xs"
            >
              <span>{worktreeLabel(row)}</span>
              {note && <span className="text-muted-foreground">{note}</span>}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NAV_BUTTON =
  "flex h-6 w-6 items-center justify-center rounded text-muted-foreground hover:bg-foreground/5 hover:text-foreground disabled:opacity-40";

/** The diff's ‹ ›, always drawn: they step through the shown file's changes. */
export function DiffNavControls({
  onPrev,
  onNext,
  disabled,
}: {
  onPrev(): void;
  onNext(): void;
  /** No file shown, or one without changes. */
  disabled?: boolean;
}) {
  return (
    <>
      <button
        type="button"
        aria-label="Previous change"
        title="Previous change"
        disabled={disabled}
        onClick={onPrev}
        className={NAV_BUTTON}
      >
        <ChevronLeft size={12} />
      </button>
      <button
        type="button"
        aria-label="Next change"
        title="Next change"
        disabled={disabled}
        onClick={onNext}
        className={NAV_BUTTON}
      >
        <ChevronRight size={12} />
      </button>
    </>
  );
}

/** The diff's ⋯ items, for the picked worktree: Open in Finder for one on this Mac, Copy path
 *  for every one ("On ‹machine›" for a machine's, copying the machine's path), as the story's
 *  worktree list offers them. */
export function DiffTabMenu({ row }: { row?: DiffWorktreeRow }) {
  const { handleCopy } = useCopyToClipboard();
  if (!row) return null;
  const actions = worktreeActions({
    path: row.path,
    machine: row.machine ? { label: row.machine } : null,
  });
  return (
    <>
      {actions.map((action) => (
        <DropdownMenuItem
          key={action.id}
          onSelect={() =>
            action.id === "open-in-finder" ? void revealPath(action.path) : handleCopy(action.path)
          }
        >
          {action.hint ? `${action.label} · ${action.hint}` : action.label}
        </DropdownMenuItem>
      ))}
    </>
  );
}
