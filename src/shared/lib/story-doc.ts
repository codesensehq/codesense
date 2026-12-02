// SPDX-License-Identifier: MIT
import type { Workspace } from "@/shared/stores/viewer-store";

/** The doc a story or epic workspace stands for: an epic's README, else the story's own file.
 *  Undefined for any other kind, or one whose doc is not known. */
export function storyDocOf(ws: Workspace | undefined | null): string | undefined {
  if (!ws) return undefined;
  if (ws.kind === "epic") return ws.epicDocPath;
  if (ws.kind === "story") return ws.storyFilePath;
  return undefined;
}
