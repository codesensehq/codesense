// SPDX-License-Identifier: MIT
import type { Workspace } from "@/shared/stores/viewer-store";
import { getKindCapabilities } from "@/shared/lib/workspace-kind-capabilities";

/** The doc a workspace's kind names in the capability table (`docPathSource`): the story's
 *  own file, an epic's README. Undefined for a kind with none, or a record missing it. */
export function kindDocPath(
  ws: Pick<Workspace, "kind" | "storyFilePath" | "epicDocPath">,
): string | undefined {
  const src = getKindCapabilities(ws.kind).docPathSource;
  return src ? ws[src] : undefined;
}

/** The doc a story or epic workspace stands for, for its story pin and Open story in viewer:
 *  its kind's doc when the kind has the story (`storyInViewer`). Undefined for any other
 *  kind, or one whose doc is not known. */
export function storyDocOf(ws: Workspace | undefined | null): string | undefined {
  if (!ws || !getKindCapabilities(ws.kind).storyInViewer) return undefined;
  return kindDocPath(ws);
}
