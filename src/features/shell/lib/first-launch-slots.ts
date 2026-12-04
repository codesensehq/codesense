// SPDX-License-Identifier: MIT
/**
 * What each slot area shows on a first launch: area id → saved workspace id, read once by
 * `applyFirstLaunchSlotDefaults`. Data only: an entry for another area needs no code.
 */
import { FOREMAN_WORKSPACE_ID } from "@/shared/lib/foreman-workspace";

import { RIGHT_AREA } from "./right-area";

/** The Foreman sits in right, so it can explain the work while the person looks around. */
export const FIRST_LAUNCH_SLOT_DEFAULTS: Readonly<Record<string, string>> = {
  [RIGHT_AREA]: FOREMAN_WORKSPACE_ID,
};
