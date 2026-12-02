// SPDX-License-Identifier: MIT
/**
 * A view tile that failed or stopped updating: it says which, with Reload (the one place a view
 * offers one); a stopped view shows a hollow dot, "Not updating since ‹time›." and Open source
 * file too. `ViewProblemLayer` lays the body over its view, which stays mounted under it.
 */
import type { ReactNode } from "react";

import { openInEditorFromCwd } from "@/shared/lib/open-in-editor";

import { useTileProblemsFlag } from "../lib/tile-problems-flag";
import { viewProblemCopy, type ViewActionId, type ViewProblem } from "../lib/tile-problems";
import { TileProblemButton, TileProblemFrame } from "./tile-problem-frame";

const ACTION_LABEL: Record<ViewActionId, string> = {
  reload: "Reload",
  "open-source": "Open source file",
};

export function ViewFailedBody({
  problem,
  filePath,
  onReload,
}: {
  problem: ViewProblem;
  filePath: string;
  onReload(): void;
}) {
  const copy = viewProblemCopy(problem);
  const run: Record<ViewActionId, () => void> = {
    reload: onReload,
    "open-source": () => openInEditorFromCwd(filePath),
  };
  return (
    <TileProblemFrame
      kind={problem.kind === "failed" ? "view-failed" : "view-stale"}
      headline={copy.headline}
      mark={copy.mark}
      markLabel={problem.kind === "failed" ? "Error" : "Not updating"}
      actions={copy.actions.map((id, at) => (
        <TileProblemButton key={id} primary={at === 0} onClick={run[id]}>
          {ACTION_LABEL[id]}
        </TileProblemButton>
      ))}
    >
      {copy.detail && <p data-testid="view-failed-detail">{copy.detail}</p>}
    </TileProblemFrame>
  );
}

/** A view with its problem body over it, while the tiles flag is on and it has one. The view
 *  stays mounted under the body, so it keeps its place and reloads where it is. */
export function ViewProblemLayer({
  problem,
  filePath,
  onReload,
  children,
}: {
  problem: ViewProblem | null;
  filePath: string;
  onReload(): void;
  children: ReactNode;
}) {
  const on = useTileProblemsFlag();
  const shown = on && problem !== null;
  return (
    <div className="relative h-full min-h-0">
      {children}
      {shown && (
        <div className="absolute inset-0 z-10 bg-background">
          <ViewFailedBody problem={problem} filePath={filePath} onReload={onReload} />
        </div>
      )}
    </div>
  );
}
