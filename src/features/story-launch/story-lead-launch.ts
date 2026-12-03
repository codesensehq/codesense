// SPDX-License-Identifier: MIT
import { openLaunchSheet } from "@/features/agents/lib/launch-sheet";

import { storyLaunchPrompt, type StoryLaunchAgent } from "./story-agent-launch";

/** An agent a team names its story lead. */
const STORY_LEAD = /story[-_ ]?lead/i;

/** The team's story lead among `agents`, when it has one. */
export function storyLeadAgent(
  agents: readonly StoryLaunchAgent[] | undefined,
): StoryLaunchAgent | undefined {
  return agents?.find((a) => STORY_LEAD.test(a.name) || STORY_LEAD.test(a.agentKey));
}

/** Opens the launch sheet on the story, with the team's story lead picked when it has one, and
 *  the story's task: the one Start an agent path a story's empty cell and empty terminal body
 *  share. */
export function openStoryLeadLaunchSheet(
  teamKey: string,
  storyId: string,
  storyFilePath: string,
  agents: readonly StoryLaunchAgent[] | undefined,
): void {
  const lead = storyLeadAgent(agents);
  openLaunchSheet({
    teamKey,
    ...(lead ? { agentKey: lead.agentKey } : {}),
    storyId,
    task: storyLaunchPrompt(storyFilePath),
  });
}
