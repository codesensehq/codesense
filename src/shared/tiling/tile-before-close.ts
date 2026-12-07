// SPDX-License-Identifier: MIT
/**
 * The one ask before tiles close. A tile kind whose close loses something (a shell's running
 * job) registers a check; `beforeClose` asks each in turn, and the close goes on only when every
 * check lets it. A refusal stops it and says why and what would let it through; so does a check
 * that throws or rejects: a close that could not be asked about does not happen.
 *
 * A check asks through the scope's `ask` (the app passes its End dialog). A caller with no asker,
 * such as a verb, gets the refusal instead of a dialog, and passes `confirm` to close anyway.
 */
import { logger } from "@/shared/lib/logger";

/** What a check asks: a title, one line per job that would end, and the confirming verb. */
interface ClosePrompt {
  title: string;
  running: string[];
  confirmLabel: string;
}

/** Shows a prompt and resolves true when the person confirms. */
type CloseAsker = (prompt: ClosePrompt) => Promise<boolean>;

/** How a close may ask. The tile keys say what closes; a check reads whatever else it needs from
 *  them, so the kit never knows whose tiles they are. */
export interface BeforeCloseScope {
  /** Asks the person; with none, a close that would need asking is refused. */
  ask?: CloseAsker;
  /** The caller already confirmed: no ask, and what would have been asked about ends. */
  confirm?: boolean;
  /** The keys close from the file area's tabs, not a workspace's tiles: a file open in both
   *  answers for the copy being closed only. */
  inArea?: boolean;
}

/** Why a close did not happen. */
type CloseRefusalReason =
  | "cancelled"
  | "runningJob"
  | "probeFailed"
  | "checkFailed"
  | "notHeld"
  | "endFailed"
  | "unsavedEdits"
  | "saveFailed";

interface CloseRefusal {
  closed: false;
  reason: CloseRefusalReason;
  /** What would let the close through. */
  fix: string;
  /** The jobs that would end, one line each, when that is the reason. */
  jobs?: string[];
  /** The files whose unsaved edits would be lost, or whose save failed, one line each, when that is the reason. */
  files?: string[];
}

export type CloseResult = { closed: true } | CloseRefusal;

export const CLOSED: CloseResult = { closed: true };

/** Lets the tiles close, or refuses with its reason. */
export type BeforeCloseCheck = (
  tileKeys: readonly string[],
  scope: BeforeCloseScope,
) => Promise<CloseResult> | CloseResult;

const checks = new Set<BeforeCloseCheck>();

/** Adds a check every close asks; returns its unregister. */
export function registerBeforeClose(check: BeforeCloseCheck): () => void {
  checks.add(check);
  return () => {
    checks.delete(check);
  };
}

/** Closed when every registered check lets `tileKeys` close; else the first refusal. */
export async function beforeClose(
  tileKeys: readonly string[],
  scope: BeforeCloseScope = {},
): Promise<CloseResult> {
  for (const check of [...checks]) {
    if (!checks.has(check)) continue;
    try {
      const result = await check(tileKeys, scope);
      if (!result.closed) return result;
    } catch (e) {
      logger.warn("tiles", `a before-close check failed, so the tiles stay: ${String(e)}`);
      return {
        closed: false,
        reason: "checkFailed",
        fix: "Try the close again; the tiles and what runs in them stay.",
      };
    }
  }
  return CLOSED;
}
