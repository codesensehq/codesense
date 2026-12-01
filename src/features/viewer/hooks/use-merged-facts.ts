// SPDX-License-Identifier: MIT
/** A merged story's span, cost and newest PR from `story_totals`, for the merged line. */
import { useEffect, useState } from "react";

import { storyTotals } from "@/tauri/commands";

import { mergedFacts, type MergedFacts } from "../lib/workspace-header-model";

const NONE: MergedFacts = { wallMs: null, costUsd: null, pr: null };

/** `storyId`'s merged figures, read once per story while `merged`; none until they arrive. */
export function useMergedFacts(storyId: string, merged: boolean): MergedFacts {
  const [read, setRead] = useState<{ storyId: string; facts: MergedFacts } | null>(null);
  useEffect(() => {
    if (!merged) return;
    let live = true;
    storyTotals({ storyIds: [storyId] })
      .then((reply) => {
        if (live) setRead({ storyId, facts: mergedFacts(reply, storyId) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [storyId, merged]);
  return merged && read?.storyId === storyId ? read.facts : NONE;
}
