// SPDX-License-Identifier: MIT
/**
 * `main`'s boot hand-back. Once `main` has applied its saved state, it tells the registry
 * (`window_main_state_applied`, in `src-tauri/src/windows/persist.rs`). The registry re-sends
 * the saved items still returning from `windows.json` as `window:items-returned`, which
 * `items-returned.ts` opens, and answers with the recovery notices, shown here once. `App`
 * calls it once `loadPersistedState` settles, which it does even when the load fails, so a
 * failed load still leaves `main` able to take the items back.
 *
 * Each returned item may carry its journal seq. Once `main` has opened the item, or it can
 * never open again, its seq waits in `appliedSeqs`. Each save of `main`'s state takes them
 * before it serializes and, once the state is on disk, confirms them
 * (`window_confirm_main_flush`), which clears their journal entries. A failed save or confirm
 * puts them back for the next save. A seq that stays outstanding is re-sent on every
 * `window_main_state_applied`; its notice shows once per launch.
 */
import { toast } from "sonner";

import { logger } from "@/shared/lib/logger";
import { windowConfirmMainFlush, windowMainStateApplied } from "@/tauri/commands";

// The seqs applied since the last save took them, in order.
let appliedSeqs: number[] = [];
// The seqs whose notice has shown this launch.
const noticedSeqs = new Set<number>();

/** Records that `seq`'s item is open in `main`, or can never open: the next save confirms it.
 *  An item with no journal entry (`null`) has nothing to confirm. */
export function markSeqApplied(seq: number | null): void {
  if (seq !== null && !appliedSeqs.includes(seq)) appliedSeqs.push(seq);
}

/** Whether `seq`'s notice is still to show this launch, remembering that it has. An item with
 *  no journal entry is never re-sent, so its notice always shows. */
export function firstNoticeOf(seq: number | null): boolean {
  if (seq === null) return true;
  if (noticedSeqs.has(seq)) return false;
  noticedSeqs.add(seq);
  return true;
}

/** Takes the applied seqs, for a save about to serialize. */
export function takeAppliedSeqs(): number[] {
  const seqs = appliedSeqs;
  appliedSeqs = [];
  return seqs;
}

/** Puts back seqs whose save or confirm failed, for the next save. */
export function restoreAppliedSeqs(seqs: readonly number[]): void {
  for (const seq of seqs) markSeqApplied(seq);
}

/** Confirms `seqs` once `main`'s state holding their items is on disk. Never throws: a failed
 *  confirm puts them back, and the save that called it still succeeds. */
export async function confirmMainFlush(seqs: readonly number[]): Promise<void> {
  if (seqs.length === 0) return;
  try {
    await windowConfirmMainFlush([...seqs]);
  } catch (e) {
    restoreAppliedSeqs(seqs);
    logger.warn("windows", `saved items not confirmed: ${String(e)}`);
  }
}

/** Forgets the applied and noticed seqs. */
export function resetBootReturnForTests(): void {
  appliedSeqs = [];
  noticedSeqs.clear();
}

/** Reports `main`'s saved state applied and shows the notices the registry answers with. */
export async function reportMainStateApplied(): Promise<void> {
  try {
    const { notices } = await windowMainStateApplied();
    for (const notice of notices) toast.info(notice);
  } catch (e) {
    logger.warn("windows", `main state applied was not reported: ${String(e)}`);
  }
}
