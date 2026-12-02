// SPDX-License-Identifier: MIT
import { forwardRef, useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, X } from "lucide-react";

import {
  MachineMark,
  useRemoteMachineIdentity,
} from "@/features/machines/components/machine-location-badge";
import { MarkdownViewer } from "@/features/dashboard/components/markdown-viewer";
import { useOrgRoot } from "@/features/git-sync/lib/use-org-root";
import { AssigneeAvatar } from "@/shared/components/person-avatar";
import { StageRail } from "@/shared/components/stage-rail";
import { useStoryDetails } from "@/shared/lib/pipeline-graph/use-story-details";
import { basename, relative } from "@/shared/lib/path";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { storyDocOf } from "@/shared/lib/story-doc";
import { useOwnsScope } from "@/shared/lib/warm-scopes";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useStatusState } from "@/shared/stores/status-taxonomy-store";
import type { Workspace } from "@/shared/stores/viewer-store";
import { contextRepoHistory } from "@/tauri/commands";

import type { OverlayPinShape } from "../lib/overlay-layout";
import { dayLabel, formatClock } from "../model";
import { Ico } from "./primitives";

/** The story an agent's chat pins: its workspace, the team that holds it and the repo key its
 *  file changes arrive on. */
export interface ChatStory {
  workspace: Workspace;
  teamKey: string;
  repoPath?: string;
}

/** The title is all the pin reads from the doc, and it does not depend on the summary
 *  headings setting. */
const NO_HEADINGS: readonly string[] = [];

const kindWord = (ws: Workspace) => (ws.kind === "epic" ? "Epic" : "Story");

/** What the chat calls the story: its kind and id, or its title, or its file's name. */
const storyName = (ws: Workspace, docPath: string | undefined) =>
  `${kindWord(ws)} ${ws.storyId || ws.storyTitle || (docPath ? basename(docPath) : "")}`.trim();

/** `live` while the chat's team shows; out of sight, what it was when the team hid. */
function useHeldWhileHidden<T>(live: T): T {
  const shown = useOwnsScope();
  const [held, setHeld] = useState(live);
  if (shown && !Object.is(held, live)) setHeld(live);
  return shown ? live : held;
}

/** The doc's live-reload signal, frozen while the chat's team is out of sight: a hidden warm
 *  team's sheet re-reads nothing until its team shows again. */
function useStoryRefresh(repo: string | undefined) {
  // The viewer's content version, never the scan counter: a counter-only event storm would
  // re-read the doc every second.
  const refreshKey = useHeldWhileHidden(
    useFileRefreshStore((s) => (repo ? s.contentRefreshKeys[repo] : undefined)) ?? 0,
  );
  const changedPaths = useHeldWhileHidden(
    useFileRefreshStore((s): Set<string> | null =>
      repo ? (s.lastChangedContextFile[repo] ?? null) : null,
    ),
  );
  return { refreshKey, changedPaths };
}

/** Each doc's last commit (ms, null for none), read once a session. */
const committedAt = new Map<string, number | null>();

/** When the doc was last committed in its context repo, read while `active`. */
function useDocCommittedAt(
  repoPath: string | undefined,
  docPath: string | undefined,
  active: boolean,
): number | null {
  const orgRoot = useOrgRoot(repoPath ?? "");
  const rel = orgRoot && docPath ? relative(orgRoot, docPath) : null;
  const key = orgRoot && rel ? `${orgRoot}\n${rel}` : null;
  const [read, setRead] = useState<{ key: string; at: number | null } | null>(null);
  useEffect(() => {
    if (!key || !orgRoot || !rel || !active || committedAt.has(key)) return;
    let live = true;
    contextRepoHistory(orgRoot, { kind: "all" }, [rel], 1, null)
      .then((page) => {
        const first = page.commits[0];
        const at = first ? first.committedAt * 1000 : null;
        committedAt.set(key, at);
        if (live) setRead({ key, at });
      })
      .catch(() => {
        // Not a git checkout, or not one this Mac can read: the pin waits for a change.
      });
    return () => {
      live = false;
    };
  }, [key, orgRoot, rel, active]);
  if (!key) return null;
  return read?.key === key ? read.at : (committedAt.get(key) ?? null);
}

/** When the story's own file last changed (ms): the later of its last commit and a change
 *  the watcher saw this session, never a change to another file in its repo. Held while the
 *  chat's team is out of sight. */
function useStoryUpdatedAt(story: ChatStory, docPath: string | undefined): number | null {
  const shown = useOwnsScope();
  const changed = useFileRefreshStore((s) => (docPath ? s.fileChangedAt[docPath] : undefined));
  const committed = useDocCommittedAt(story.repoPath, docPath, shown);
  return useHeldWhileHidden(Math.max(changed ?? 0, committed ?? 0) || null);
}

/** "updated 14:06" today, "updated yesterday" or "updated Mon, 30 Nov" before. */
function updatedLabel(at: number): string {
  const day = dayLabel(at);
  if (day === "Today") return `updated ${formatClock(at)}`;
  return `updated ${day === "Yesterday" ? "yesterday" : day}`;
}

/**
 * The story a story or epic workspace's chats pin first, ahead of the agent's own pins: its
 * kicker, id and title, where it runs, who has it, its stage and when its file last changed,
 * in the pins row's `shape` (the one-line chip keeps the kicker and id). Never one of the
 * agent's pins: no Unpin, not counted. A button: it opens the story in the chat's sheet.
 */
export const StoryPin = forwardRef<
  HTMLButtonElement,
  { story: ChatStory; shape: OverlayPinShape; open: boolean; onOpen: () => void }
>(function StoryPin({ story, shape, open, onOpen }, ref) {
  const ws = story.workspace;
  const epic = ws.kind === "epic";
  const kicker = kindWord(ws);
  const docPath = storyDocOf(ws);
  const details = useStoryDetails(docPath, NO_HEADINGS);
  const title = ws.storyTitle || details.data?.titleMeta || details.data?.title || "";
  const machine = useRemoteMachineIdentity(ws);
  const stage = useStatusState(ws.storyStatus);
  const stageName = ws.storyStatus ? (stage?.label ?? ws.storyStatus) : null;
  const assignee = epic ? null : (ws.storyAssignedTo ?? null);
  const at = useStoryUpdatedAt(story, docPath);
  const updated = at ? updatedLabel(at) : null;
  const key = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-story-hud"));
  const label = [
    `${kicker} ${ws.storyId ?? ""}`.trim(),
    title,
    stageName,
    updated,
    assignee && `assigned to ${assignee}`,
    machine?.words,
  ]
    .filter(Boolean)
    .join(", ");
  const line = shape === "line";
  return (
    <button
      ref={ref}
      type="button"
      className="ibx-pk ibx-pk-story"
      data-shape={shape}
      data-testid="chat-overlay-story-pin"
      aria-expanded={open}
      aria-label={`${label}. ${open ? "Close" : "Open"} the story${key ? ` (${key})` : ""}`}
      onClick={onOpen}
    >
      <BookOpen className="ibx-pk-g" aria-hidden size={12} />
      <span className="ibx-pk-k">{kicker}</span>
      <span className="ibx-pk-id">{ws.storyId}</span>
      {!line && title && (
        <span className="ibx-pk-t" title={title}>
          {title}
        </span>
      )}
      {!line && (machine || assignee) && (
        <span className="ibx-pk-m">
          {machine && <MachineMark identity={machine} testId="chat-overlay-story-machine" />}
          {assignee && (
            <span className="inline-flex shrink-0" data-testid="chat-overlay-story-assignee">
              <AssigneeAvatar login={assignee} size="sm" />
            </span>
          )}
        </span>
      )}
      {!line && (stageName || updated) && (
        <span className="ibx-pk-ls">
          <span className="ibx-pk-l ibx-pk-stage" data-testid="chat-overlay-story-stage">
            {ws.storyStatus && <StageRail status={ws.storyStatus} labelled={false} />}
            {[stageName, updated].filter(Boolean).join(" · ")}
          </span>
        </span>
      )}
    </button>
  );
});

/** The rendered doc's blocks a change can mark: the innermost of each nesting, so a list
 *  item holding paragraphs marks the paragraph that changed, not the whole item. */
const BLOCKS = "h1, h2, h3, h4, h5, h6, p, li, pre, blockquote, td, th, dt, dd";
function storyBlocks(root: HTMLElement): { el: HTMLElement; text: string }[] {
  const out: { el: HTMLElement; text: string }[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(BLOCKS)) {
    if (el.querySelector(BLOCKS)) continue;
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text) out.push({ el, text });
  }
  return out;
}

/** The blocks of each story the person last had on screen, by doc. Runtime-only: the first
 *  open after a launch marks nothing. */
const seenBlocks = new Map<string, Set<string>>();

/**
 * The whole story (or an epic's README) in the chat's sheet, through the markdown viewer,
 * live on file changes. It marks each block that is new or changed since the person last had
 * the story open; its head names the doc, says when it last refreshed and, when something is
 * marked, what the highlight means. A hidden warm team's sheet stays as it was: it re-reads
 * nothing and marks nothing seen until its team shows again. Esc is the chat's.
 */
export function StorySheet({ story, onClose }: { story: ChatStory; onClose: () => void }) {
  const ws = story.workspace;
  const docPath = storyDocOf(ws);
  const shown = useOwnsScope();
  const { refreshKey, changedPaths } = useStoryRefresh(story.repoPath);
  const bodyRef = useRef<HTMLDivElement>(null);
  const shownRef = useRef(shown);
  useEffect(() => {
    shownRef.current = shown;
  }, [shown]);
  // What this open compares against: the blocks seen before it, taken at its first commit.
  const baseline = useRef<{ doc: string; blocks: Set<string> | null } | null>(null);
  // When the viewer last put the doc on screen: a re-read lands after its parse, not on the bump.
  const [refreshedAt, setRefreshedAt] = useState(() => Date.now());
  const [marked, setMarked] = useState(0);
  // Stable: the viewer calls it from an effect keyed on it, so a new one each render would
  // commit again and loop.
  const committed = useCallback(() => {
    setRefreshedAt(Date.now());
    const root = bodyRef.current;
    if (!root || !docPath) return;
    if (baseline.current?.doc !== docPath)
      baseline.current = { doc: docPath, blocks: seenBlocks.get(docPath) ?? null };
    const before = baseline.current.blocks;
    const blocks = storyBlocks(root);
    let n = 0;
    for (const { el, text } of blocks) {
      const changed = before !== null && !before.has(text);
      el.toggleAttribute("data-story-changed", changed);
      if (changed) n++;
    }
    setMarked(n);
    if (shownRef.current) seenBlocks.set(docPath, new Set(blocks.map((b) => b.text)));
  }, [docPath]);
  const key = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-story-hud"));
  const name = storyName(ws, docPath);
  const file = docPath ? basename(docPath) : "";
  return (
    <section
      className="ibx-ov-sheet ibx-ov-story-sheet"
      data-in-place="true"
      data-testid="chat-overlay-story-sheet"
      aria-label={name}
      tabIndex={-1}
    >
      <div className="ibx-ov-sheet-h" data-testid="chat-overlay-story-sheet-head">
        <b>{name}</b>
        <span className="ibx-ov-story-file" title={docPath}>
          {file}
        </span>
        <span className="ibx-ov-story-when">refreshed {formatClock(refreshedAt)}</span>
        {marked > 0 && (
          <span className="ibx-ov-story-why">
            <mark>highlighted</mark>: changed since you last opened it
          </span>
        )}
        <span className="ibx-ov-sp" />
        <button
          type="button"
          className="ibx-ov-btn"
          aria-label={`Close the story${key ? ` (${key})` : ""}`}
          title={`Close the story${key ? ` · ${key}` : ""}`}
          onClick={onClose}
        >
          <Ico icon={X} sm />
        </button>
      </div>
      <div ref={bodyRef} className="ibx-ov-sheet-b ibx-ov-story-body">
        {docPath ? (
          <MarkdownViewer
            filePath={docPath}
            refreshKey={refreshKey}
            changedPaths={changedPaths}
            teamContentPath=""
            hostTeamKey={story.teamKey}
            onContentCommitted={committed}
          />
        ) : (
          <span className="ibx-ov-gone">This {kindWord(ws).toLowerCase()} has no file.</span>
        )}
      </div>
    </section>
  );
}
