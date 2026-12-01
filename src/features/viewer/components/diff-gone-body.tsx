// SPDX-License-Identifier: MIT
/**
 * A diff tile whose worktree is gone: "This worktree is gone", with "Its story merged in #‹n›."
 * when it did, and Show the PR, Show another worktree ▾ (the story's other worktrees, shown in
 * this tile's place) and Remove (this tile only).
 */
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { logger } from "@/shared/lib/logger";
import { getErrorMessage } from "@/shared/lib/error-message";
import { buildTeamKey } from "@/shared/lib/team-key";
import { tileRefOfKey } from "@/shared/tiling/tile-kinds";
import type { FrameTeam } from "@/tauri/commands";

import { diffTileState, rememberedDiffStory, useMergedPr, type MergedPr } from "../lib/diff-gone";
import { useTileProblemsFlag } from "../lib/tile-problems-flag";
import { useWorktreeRosterStore } from "../stores/worktree-roster-store";
import { closeKeyInTiles } from "../lib/tile-key-actions";
import { replaceKeyInTiles } from "../lib/tile-key-replace";
import { diffGoneCopy } from "../lib/tile-problems";
import { TileProblemButton, TileProblemFrame } from "./tile-problem-frame";
import { diffKeyOfRow, useDiffWorktrees, type DiffWorktreeRow } from "./tile-tab-faces";

const NO_OTHER = "The story has no other worktree.";

const rowLabel = (row: DiffWorktreeRow) =>
  row.machine ? `${row.machine}, ${row.branch}` : `${row.branch} (${row.kind})`;

export function DiffGoneBody({
  pr,
  others,
  onShowPr,
  onPick,
  onRemove,
}: {
  pr: MergedPr | null;
  others: readonly DiffWorktreeRow[];
  onShowPr(): void;
  onPick(row: DiffWorktreeRow): void;
  onRemove(): void;
}) {
  const copy = diffGoneCopy(pr?.number ?? null);
  const label = (
    <>
      Show another worktree
      <ChevronDown aria-hidden />
    </>
  );
  return (
    <TileProblemFrame
      kind="diff-gone"
      headline={copy.headline}
      mark="ended"
      markLabel="Gone"
      actions={
        <>
          {pr?.url && (
            <TileProblemButton primary onClick={onShowPr}>
              Show the PR
            </TileProblemButton>
          )}
          {others.length === 0 ? (
            <TileProblemButton dimmed={NO_OTHER}>{label}</TileProblemButton>
          ) : (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="outline">
                  {label}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center">
                {others.map((row) => (
                  <DropdownMenuItem
                    key={diffKeyOfRow(row)}
                    onSelect={() => onPick(row)}
                    className="text-xs"
                  >
                    {rowLabel(row)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <TileProblemButton onClick={onRemove}>Remove</TileProblemButton>
        </>
      }
    >
      {copy.merged && <p data-testid="diff-gone-merged">{copy.merged}</p>}
    </TileProblemFrame>
  );
}

/** The gone body of the diff tile `tileKey` in `teamKey`'s tiles, whose story is `storyId`. */
export function DiffGoneTile({
  tileKey,
  teamKey,
  storyId,
}: {
  tileKey: string;
  teamKey: string;
  storyId: string | null;
}) {
  const pr = useMergedPr(storyId);
  const others = useDiffWorktrees().filter((row) => diffKeyOfRow(row) !== tileKey);
  return (
    <DiffGoneBody
      pr={pr}
      others={others}
      onShowPr={() => {
        if (pr?.url)
          openUrl(pr.url).catch((e: unknown) =>
            logger.warn("tiles", `opening the PR failed: ${getErrorMessage(e)}`),
          );
      }}
      onPick={(row) => replaceKeyInTiles(teamKey, tileKey, diffKeyOfRow(row))}
      onRemove={() => closeKeyInTiles(teamKey, tileKey)}
    />
  );
}

/** A diff tile whose worktree the story doesn't list: the gone body once the roster shows the
 *  worktree is gone and the tiles flag is on, else `fallback`. */
export function DiffMissingBody({
  tileKey,
  place,
  fallback,
}: {
  tileKey: string;
  place: { team: FrameTeam | null };
  fallback: ReactNode;
}) {
  const on = useTileProblemsFlag();
  const roster = useWorktreeRosterStore((s) => s.rows);
  const rosterError = useWorktreeRosterStore((s) => s.error);
  const ref = tileRefOfKey(tileKey);
  const worktree = ref?.kind === "diff" ? ref.worktree : null;
  const gone =
    on &&
    worktree !== null &&
    diffTileState({ roster, rosterError, rowFound: false, worktree }) === "gone";
  if (!gone || !worktree || !place.team) return fallback;
  return (
    <DiffGoneTile
      tileKey={tileKey}
      teamKey={buildTeamKey(place.team.org, place.team.team)}
      storyId={rememberedDiffStory(worktree)}
    />
  );
}
