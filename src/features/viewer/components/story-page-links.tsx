// SPDX-License-Identifier: MIT
/**
 * The story page's links inside its story workspace: Diff, by the header Diff button's live and
 * dimmed rule, and Story lead, which shows the lead's tile. With no story lead the link is absent
 * and the crumb reads "no story lead".
 */
import { goToSession } from "@/features/inbox/actions";
import {
  useInboxSessionsStore,
  useWatchInboxSessions,
} from "@/features/inbox/hooks/use-inbox-sessions";

import { useStoryDiff } from "../hooks/use-story-diff";
import { agentKeyOfHandle } from "../lib/session-of-agent-key";
import { storyLead } from "../lib/story-workspace";
import { openKeyInTiles } from "../lib/tile-key-actions";

export function StoryPageLinks({
  teamKey,
  storyId,
  merged,
}: {
  teamKey: string;
  storyId: string;
  merged: boolean;
}) {
  useWatchInboxSessions();
  const leadHandle = useInboxSessionsStore((s) => storyLead(storyId, s.sessions)?.handle ?? null);
  const { diff, face, key } = useStoryDiff(storyId, merged);
  const showLead = () => {
    if (!leadHandle) return;
    const leadKey = agentKeyOfHandle(leadHandle);
    // A lead no agent key names (a hand-started shell) is shown where its session is.
    if (!leadKey || !openKeyInTiles(teamKey, leadKey)) void goToSession(leadHandle);
  };
  return (
    <nav
      aria-label="Story links"
      className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-1 text-xs"
    >
      <button
        type="button"
        data-testid="story-link-diff"
        data-state={diff.state}
        aria-disabled={face.live ? undefined : "true"}
        title={face.tip}
        className={`underline-offset-2 hover:underline ${face.live ? "" : "opacity-50"}`}
        onClick={() => {
          if (face.live && key) openKeyInTiles(teamKey, key);
        }}
      >
        {face.label}
      </button>
      {leadHandle ? (
        <button
          type="button"
          data-testid="story-link-lead"
          className="underline-offset-2 hover:underline"
          onClick={showLead}
        >
          Story lead
        </button>
      ) : (
        <span className="text-muted-foreground" data-testid="story-link-no-lead">
          no story lead
        </span>
      )}
    </nav>
  );
}
