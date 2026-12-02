// SPDX-License-Identifier: MIT
import { useEffect, useState } from "react";

import { readFile } from "@/tauri/commands";

import { storySummary } from "../lib/story-summary";
import { storyPr } from "../lib/workspace-header-model";

export interface StoryFacts {
  title: string | null;
  stage: string | null;
  /** The PR it merged in, from the front matter's `pr`, when it names one. */
  pr: number | null;
}

const NO_FACTS: StoryFacts = { title: null, stage: null, pr: null };

/**
 * The story file's title, stage and PR, read again when its path changes, and when `refresh`
 * changes (a team's tree, so a stage written while the reader shows reaches it).
 */
export function useStoryFacts(path: string | undefined, refresh?: unknown): StoryFacts {
  const [facts, setFacts] = useState<StoryFacts & { path?: string }>(NO_FACTS);
  useEffect(() => {
    if (!path) return;
    let live = true;
    readFile(path)
      .then((text) => {
        const { title, stage } = storySummary(text);
        if (live) setFacts({ path, title, stage, pr: storyPr(text) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [path, refresh]);
  return facts.path === path ? facts : NO_FACTS;
}
