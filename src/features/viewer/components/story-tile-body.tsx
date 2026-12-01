// SPDX-License-Identifier: MIT
/**
 * A story page as a tile's body: the story's file through `StoryAwareMarkdown`, which opens the
 * owning team's story page for it. The team is the story workspace's, else the team on screen
 * when the body first mounted (its `place`), which no team switch changes; the file comes from
 * that team's pipeline tree.
 *
 * In a small tile it shows a small form above the page, which stays mounted and hidden, so its
 * frame never loads again: at XS the title, stage and Purpose with More; when short the title,
 * stage and next step. The form reads the story's file when it first shows, and again on each
 * new scan of the team's tree.
 *
 * Inside a story workspace the page carries its Overview · Tasks strip and its Diff and Story lead
 * links (`StoryPageLinks`). Tasks lists the story's tasks over the page, which stays mounted.
 */
import { useEffect, useState } from "react";

import { StoryAwareMarkdown } from "@/features/dashboard/components/story-aware-markdown";
import { storyFilePathFromTree } from "@/shared/lib/pipeline-graph/resolve-story-file-path";
import { pathToTeamContentDirSync } from "@/shared/lib/team-content-path";
import { buildTeamKey } from "@/shared/lib/team-key";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import { useTileSizeClass } from "@/shared/tiling/use-tile-size-class";
import { readFile, type FrameTeam } from "@/tauri/commands";

import type { TilePlace } from "@/features/shell/components/tile-body-kinds";

import { StoryPageLinks, type StoryPageView } from "./story-page-links";
import { isMergedStage } from "../lib/close-and-keep";
import { storySummary, type StorySummary, type StoryTask } from "../lib/story-summary";
import { useTeamTree } from "../lib/team-surface-store";

const STORY_PAGE = /^story-page:(.+)$/;

export function StoryTileBody({
  tileKey,
  context,
  place,
  storyTeam,
}: {
  tileKey: string;
  context: TileBodyContext;
  /** The org root and team on screen when the body first mounted. */
  place: TilePlace;
  /** The team of the story workspace the tile sits in. */
  storyTeam?: FrameTeam | null;
}) {
  const storyId = STORY_PAGE.exec(tileKey)?.[1] ?? null;
  const { org = null, team = null } = storyTeam ?? place.team ?? {};
  const teamKey = org && team ? buildTeamKey(org, team) : null;
  const tree = useTeamTree(teamKey);
  const filePath = tree && storyId ? storyFilePathFromTree(tree, storyId) : null;

  const size = useTileSizeClass();
  const form = size.xs ? "xs" : size.short ? "short" : null;
  // Inside a story workspace the strip needs the stage and tasks at every size.
  const summary = useSummary(form || storyTeam ? filePath : null, tree);
  const [view, setView] = useState<StoryPageView>("overview");
  const tasks = summary?.tasks ?? null;
  const showTasks = !!storyTeam && view === "tasks";

  const { reportLoading } = context;
  const waiting = !!teamKey && !tree;
  useEffect(() => reportLoading(waiting), [waiting, reportLoading]);

  if (!storyId || !team || !teamKey || !tree) return null;
  if (!filePath)
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center p-6 text-center text-sm text-muted-foreground"
      >
        {storyId} isn't in {team}'s stories.
      </div>
    );
  return (
    <>
      <div hidden={form !== null} className="flex h-full w-full flex-col">
        {storyTeam && (
          <StoryPageLinks
            teamKey={teamKey}
            storyId={storyId}
            merged={isMergedStage(summary?.stage ?? null)}
            view={view}
            onView={setView}
            tasks={tasks && { done: tasks.filter((t) => t.done).length, total: tasks.length }}
          />
        )}
        {showTasks && <StoryTasks tasks={tasks} />}
        <div hidden={showTasks} className="min-h-0 w-full flex-1">
          <StoryAwareMarkdown
            hostTeamKey={teamKey}
            filePath={filePath}
            teamContentPath={pathToTeamContentDirSync(place.orgRoot, team)}
          />
        </div>
      </div>
      {form && <StorySmallForm form={form} summary={summary} storyId={storyId} />}
    </>
  );
}

/** The story's summary while `filePath` is set, read again on each new tree. */
function useSummary(filePath: string | null, tree: unknown): StorySummary | null {
  const [read, setRead] = useState<{ path: string; summary: StorySummary } | null>(null);
  useEffect(() => {
    if (!filePath) return;
    let live = true;
    readFile(filePath).then(
      (text) => live && setRead({ path: filePath, summary: storySummary(text) }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [filePath, tree]);
  return read && read.path === filePath ? read.summary : null;
}

function StoryTasks({ tasks }: { tasks: StoryTask[] | null }) {
  if (tasks === null) return <div className="min-h-0 flex-1" />;
  if (tasks.length === 0)
    return (
      <p className="min-h-0 flex-1 p-3 text-sm text-muted-foreground">The story lists no tasks.</p>
    );
  return (
    <ul data-testid="story-tasks" className="min-h-0 flex-1 overflow-auto p-3 text-sm">
      {tasks.map((task, i) => (
        <li
          key={i}
          className="flex items-baseline gap-2 py-0.5"
          style={{ paddingLeft: `${task.depth * 1.25}rem` }}
        >
          <span className={task.done ? "text-foreground" : "text-muted-foreground"}>
            <span aria-hidden>{task.done ? "✓" : "○"}</span>
            <span className="sr-only">{task.done ? "done" : "open"}</span>
          </span>
          <span className={task.done ? "text-muted-foreground" : "text-foreground"}>
            {task.text}
          </span>
        </li>
      ))}
    </ul>
  );
}

function StorySmallForm({
  form,
  summary,
  storyId,
}: {
  form: "xs" | "short";
  summary: StorySummary | null;
  storyId: string;
}) {
  const [more, setMore] = useState(false);
  return (
    <div data-story-form={form} className="flex h-full flex-col gap-2 overflow-auto p-3 text-sm">
      <div className="flex min-w-0 items-start gap-2">
        <h2 className="min-w-0 flex-1 font-medium break-words text-foreground">
          {summary?.title ?? storyId}
        </h2>
        {summary?.stage && (
          <span className="flex-shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
            {summary.stage}
          </span>
        )}
      </div>
      {form === "xs" && summary?.purpose && (
        <div className="flex flex-col items-start gap-1">
          <p className={`whitespace-pre-line text-muted-foreground ${more ? "" : "line-clamp-4"}`}>
            {summary.purpose}
          </p>
          <button
            type="button"
            onClick={() => setMore((m) => !m)}
            className="text-xs text-foreground underline-offset-2 hover:underline"
          >
            {more ? "Less" : "More"}
          </button>
        </div>
      )}
      {form === "short" && summary?.nextStep && (
        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Next step</span>
          <p className="text-foreground">{summary.nextStep}</p>
        </div>
      )}
    </div>
  );
}
