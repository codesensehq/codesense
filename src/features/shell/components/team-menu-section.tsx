// SPDX-License-Identifier: MIT
import { cn } from "@/lib/utils";
import { MENU_ITEM, MenuLeadSpacer } from "@/shared/components/menu-section";
import { toastFailure } from "@/shared/lib/with-error-toast";
import {
  scratchTeamKey,
  useScratchTeamUse,
  useScratchTeamUseStore,
} from "@/shared/stores/scratch-team-use-store";

/**
 * SLW-PT-20 — "Use my private items in ‹Team›": the real per-team switch, stored in
 * the user's scratch space and honoured by every backend fold (files, agents,
 * routines). Off means none of your private items apply in this team;
 * your private space itself is untouched. The identity menu names no team (`label`), as
 * the title bar shows the context repo alone; the switch still sets the active team's choice.
 */
export function ScratchItemsSwitch({
  orgSlug,
  team,
  inMenu = true,
  label,
}: {
  orgSlug: string;
  team: string;
  inMenu?: boolean;
  /** The row's text, in place of "Use my private items in ‹team›". */
  label?: string;
}) {
  const on = useScratchTeamUse(orgSlug, team);
  const saving = useScratchTeamUseStore((s) => s.saving[scratchTeamKey(orgSlug, team)] === true);
  const setOn = useScratchTeamUseStore((s) => s.set);
  // A menu item that toggles in place (the menu stays open); the switch is its picture.
  return (
    <button
      type="button"
      role={inMenu ? "menuitemcheckbox" : "switch"}
      aria-checked={on}
      disabled={saving}
      data-testid="team-switcher-scratch-items"
      title={
        label
          ? "Covers this context repo's work: your private files in its worktrees, your agents, and your Only me routines fired by its sessions. Scheduled routines keep their own schedule."
          : `Covers ${team}'s work: your private files in its worktrees, your agents in ${team}, and your Only me routines fired by its sessions. Scheduled routines keep their own schedule.`
      }
      onClick={() => {
        setOn(orgSlug, team, !on).catch((err: unknown) =>
          toastFailure("Couldn't change your private items for this team", err),
        );
      }}
      className={MENU_ITEM}
    >
      {inMenu && <MenuLeadSpacer />}
      <span className="min-w-0 flex-1 truncate">{label ?? `Use my private items in ${team}`}</span>
      <span
        aria-hidden="true"
        data-slot="switch"
        className={cn(
          "relative inline-flex h-[14px] w-[24px] shrink-0 items-center rounded-full p-px transition-colors",
          on
            ? // A switch's on fill, not a hand-rolled button (Rule 2).
              // eslint-disable-next-line no-restricted-syntax
              "bg-primary"
            : "bg-input dark:bg-input/80",
        )}
      >
        <span
          className={cn(
            "block size-3 rounded-full bg-background transition-transform",
            on ? "translate-x-[10px] dark:bg-primary-foreground" : "dark:bg-foreground",
          )}
        />
      </span>
    </button>
  );
}
