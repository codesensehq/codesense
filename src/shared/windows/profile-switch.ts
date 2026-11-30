// SPDX-License-Identifier: MIT
/**
 * The windows' part of a profile switch (`local-profile-store.ts` `select`). Only `main`
 * switches: a satellite shows `main` and says so. Before `main` flushes the old profile's
 * state, `window_return_all` takes every satellite's items back under a freeze and closes the
 * satellites; `main` applies its slice's owners and the returned items, so the flush saves
 * them. A satellite holding an unsaved edit, or one not answering, refuses the whole switch
 * with nothing closed. A switch that fails after the return lifts the freeze
 * ([`unfreezeAfterFailedSwitch`]); a switch that succeeds reloads, and the freeze ends when
 * the new profile's state is applied.
 */
import { toast } from "sonner";

import { isMainWindow } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import {
  windowReturnAll,
  windowShowMain,
  windowUnfreezeMembership,
  type ReturnRefusal,
} from "@/tauri/commands";

import { FINISH_OR_DISCARD_EDIT, WINDOW_CLOSING_NOTICE } from "./closing";
import { applyReturnedItems } from "./items-returned";
import { applyOwnerMap } from "./owner-map";

/** Whether this window may switch profiles. A satellite shows `main` instead. */
export async function switchesHere(): Promise<boolean> {
  if (isMainWindow()) return true;
  toast.info("Switch profiles from the main window");
  await windowShowMain().catch((e) => logger.warn("windows", `show main failed: ${e}`));
  return false;
}

const isRefusal = (e: unknown): e is ReturnRefusal =>
  typeof e === "object" && e !== null && "reason" in e;

function refusalNotice({ reason }: ReturnRefusal): string {
  switch (reason) {
    case "dirty":
      return FINISH_OR_DISCARD_EDIT;
    case "unresponsive":
      return "A window is not responding; try again";
    case "busy":
      return WINDOW_CLOSING_NOTICE;
    default:
      return "Windows are changing; try again";
  }
}

/** Takes every satellite's items back into `main` for the switch. `false` when a window
 *  refused, with its notice shown and nothing closed. Throws on any other failure. A `gone`
 *  refusal, or a throw applying what came back, comes after the return: it lifts the freeze. */
export async function returnSatellitesForSwitch(): Promise<boolean> {
  let returned;
  try {
    returned = await windowReturnAll();
  } catch (e) {
    if (!isRefusal(e)) throw e;
    if (e.reason === "gone") await unfreezeAfterFailedSwitch();
    toast.info(refusalNotice(e));
    return false;
  }
  try {
    applyOwnerMap(returned.mainSlice.owners ?? {});
    if (returned.items.length > 0) {
      applyReturnedItems({ items: returned.items, seqs: returned.seqs, reason: "profile_switch" });
    }
  } catch (e) {
    await unfreezeAfterFailedSwitch();
    throw e;
  }
  return true;
}

/** A switch failed after its return: windows may open and move again. */
export async function unfreezeAfterFailedSwitch(): Promise<void> {
  await windowUnfreezeMembership().catch((e) =>
    logger.warn("windows", `unfreeze after a failed switch failed: ${e}`),
  );
}
