// SPDX-License-Identifier: MIT
/**
 * A team deletion, for every window. In `main` the registry goes first
 * (`window_team_removed`): the items satellites held of the team come back to `main` as
 * `removed_team` (`items-returned.ts` opens none of them and posts one notice), so the
 * `closeTeam` that follows ends their sessions too. A failed call is logged and `main` still
 * closes the team. A satellite skips the call (the command is main-only; `main`'s call covers
 * it) and closes only its own state for the team.
 *
 * Only a deletion comes here. A discovery drop, a profile switch, a logout and archiving a
 * team send nothing; a detached context repo returns its items from the Rust detach itself.
 */
import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { windowTeamRemoved } from "@/tauri/commands";

/** Gives the satellite items of the deleted teams `teams` (team keys) back to `main`. */
export async function teamRemovedEverywhere(teams: string[]): Promise<void> {
  if (!isMainWindow()) return;
  try {
    await windowTeamRemoved(teams);
  } catch (e) {
    logger.warn("windows", `removal of ${teams.join(", ")} in the registry failed: ${String(e)}`);
  }
}
