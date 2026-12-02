// SPDX-License-Identifier: MIT
import { forwardRef, useCallback, useEffect, useState } from "react";
import { BookOpen, X } from "lucide-react";

import {
  MachineMark,
  useRemoteMachineIdentity,
} from "@/features/machines/components/machine-location-badge";
import { MarkdownViewer } from "@/features/dashboard/components/markdown-viewer";
import { AssigneeAvatar } from "@/shared/components/person-avatar";
import { StageRail } from "@/shared/components/stage-rail";
import { useSummaryHeadings } from "@/shared/hooks/use-summary-headings";
import { useStoryDetails } from "@/shared/lib/pipeline-graph/use-story-details";
import { basename } from "@/shared/lib/path";
import { formatKeystrokeDisplay } from "@/shared/lib/shortcuts/keystroke";
import { storyDocOf } from "@/shared/lib/story-doc";
import { useOwnsScope } from "@/shared/lib/warm-scopes";
import { useFileRefreshStore } from "@/shared/stores/file-refresh-store";
import { useEffectiveShortcut } from "@/shared/stores/shortcuts-store";
import { useStatusState } from "@/shared/stores/status-taxonomy-store";
import type { Workspace } from "@/shared/stores/viewer-store";

import type { OverlayPinShape } from "../lib/overlay-layout";
import { Ico } from "./primitives";

/** The story an agent's chat pins: its workspace, the team that holds it and the repo key its
 *  file changes arrive on. */
export interface ChatStory {
  workspace: Workspace;
  teamKey: string;
  repoPath?: string;
}

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** The doc's live-reload signal, frozen while the team the chat sits in is out of sight: a
 *  hidden warm team's sheet re-reads nothing until its team shows again. `at` is when the file
 *  last changed (the open time until then). */
function useStoryRefresh(story: ChatStory, docPath: string | undefined) {
  const shown = useOwnsScope();
  const repo = story.repoPath;
  // The viewer's content version, never the scan counter: a counter-only event storm would
  // re-read the doc every second.
  const liveKey = useFileRefreshStore((s) => (repo ? s.contentRefreshKeys[repo] : undefined)) ?? 0;
  const liveChanged = useFileRefreshStore((s): Set<string> | null =>
    repo ? (s.lastChangedContextFile[repo] ?? null) : null,
  );
  const [held, setHeld] = useState({ key: liveKey, changed: liveChanged });
  if (shown && (held.key !== liveKey || held.changed !== liveChanged))
    setHeld({ key: liveKey, changed: liveChanged });
  const { key, changed } = held;
  const [at, setAt] = useState(() => Date.now());
  useEffect(() => {
    if (!repo) return;
    return useFileRefreshStore.subscribe((s, prev) => {
      if (s.contentRefreshKeys[repo] !== prev.contentRefreshKeys[repo]) setAt(Date.now());
    });
  }, [repo]);
  return {
    refreshKey: key,
    changedPaths: changed,
    at,
    changed: !!docPath && key > 0 && !!changed?.has(docPath),
  };
}

/**
 * The story a story or epic workspace's chats pin first, ahead of the agent's own pins: its
 * kicker, id and title, where it runs, who has it and its stage, in the pins row's `shape`
 * (the one-line chip keeps the kicker and id). Never one of the agent's pins: no Unpin, not
 * counted. A button: it opens the story in the chat's sheet.
 */
export const StoryPin = forwardRef<
  HTMLButtonElement,
  { story: ChatStory; shape: OverlayPinShape; open: boolean; onOpen: () => void }
>(function StoryPin({ story, shape, open, onOpen }, ref) {
  const ws = story.workspace;
  const epic = ws.kind === "epic";
  const kicker = epic ? "Epic" : "Story";
  const docPath = storyDocOf(ws);
  const details = useStoryDetails(docPath, useSummaryHeadings());
  const title = ws.storyTitle || details.data?.titleMeta || details.data?.title || "";
  const machine = useRemoteMachineIdentity(ws);
  const stage = useStatusState(ws.storyStatus);
  const stageName = ws.storyStatus ? (stage?.label ?? ws.storyStatus) : null;
  const assignee = epic ? null : (ws.storyAssignedTo ?? null);
  const { at, refreshKey } = useStoryRefresh(story, docPath);
  const updated = refreshKey > 0 ? `updated ${hhmm(at)}` : null;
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
          {machine && <MachineMark identity={machine} />}
          {assignee && <AssigneeAvatar login={assignee} size="sm" className="shrink-0" />}
        </span>
      )}
      {!line && (stageName || updated) && (
        <span className="ibx-pk-ls">
          <span className="ibx-pk-l ibx-pk-stage">
            {ws.storyStatus && <StageRail status={ws.storyStatus} labelled={false} />}
            {[stageName, updated].filter(Boolean).join(" · ")}
          </span>
        </span>
      )}
    </button>
  );
});

/**
 * The whole story (or an epic's README) in the chat's sheet, through the markdown viewer,
 * live on file changes: its head names the doc, says when it last refreshed and what the
 * highlight means. Esc or Close shuts it. A hidden warm team's sheet stays as it was: it
 * re-reads nothing and owns no keys until its team shows again.
 */
export function StorySheet({ story, onClose }: { story: ChatStory; onClose: () => void }) {
  const ws = story.workspace;
  const docPath = storyDocOf(ws);
  const ownsKeys = useOwnsScope();
  const { refreshKey, changedPaths, changed } = useStoryRefresh(story, docPath);
  // When the viewer last put the doc on screen: a re-read lands after its parse, not on the bump.
  const [refreshedAt, setRefreshedAt] = useState(() => Date.now());
  // Stable: the viewer calls it from an effect keyed on it, so a new one each render would
  // commit again and loop.
  const committed = useCallback(() => setRefreshedAt(Date.now()), []);
  const key = formatKeystrokeDisplay(useEffectiveShortcut("viewer.toggle-story-hud"));
  const name = `${ws.kind === "epic" ? "Epic" : "Story"} ${ws.storyId ?? ""}`.trim();
  const file = docPath ? basename(docPath) : "";
  return (
    <section
      className="ibx-ov-sheet ibx-ov-story-sheet"
      data-in-place="true"
      data-testid="chat-overlay-story-sheet"
      aria-label={name}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !ownsKeys || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
    >
      <div className="ibx-ov-sheet-h" data-testid="chat-overlay-story-sheet-head">
        <b>{name}</b>
        <span className="ibx-ov-story-file" title={docPath}>
          {file}
        </span>
        <span className="ibx-ov-story-when">refreshed {hhmm(refreshedAt)}</span>
        {changed && (
          <span className="ibx-ov-story-why">highlighted: changed since you last opened it</span>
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
      <div className="ibx-ov-sheet-b ibx-ov-story-body">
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
          <span className="ibx-ov-gone">This {name.split(" ")[0]!.toLowerCase()} has no file.</span>
        )}
      </div>
    </section>
  );
}
