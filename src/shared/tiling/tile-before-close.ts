// SPDX-License-Identifier: MIT
/**
 * The one ask before tiles close. A tile kind whose close loses something (a shell's running
 * job) registers a check; `beforeClose` asks each in turn, and the close goes on only when every
 * check says yes. A cancel stops it, and so does a check that throws or rejects: a close that
 * could not be asked about does not happen.
 */
import { logger } from "@/shared/lib/logger";

/** Which team's tiles are closing; null when the caller does not know. */
export interface BeforeCloseScope {
  teamKey: string | null;
}

/** Resolves true when the tiles may close, false to keep them. */
export type BeforeCloseCheck = (
  tileKeys: readonly string[],
  scope: BeforeCloseScope,
) => Promise<boolean> | boolean;

const checks = new Set<BeforeCloseCheck>();

/** Adds a check every close asks; returns its unregister. */
export function registerBeforeClose(check: BeforeCloseCheck): () => void {
  checks.add(check);
  return () => {
    checks.delete(check);
  };
}

/** True when every registered check lets `tileKeys` close; false at the first that does not. */
export async function beforeClose(
  tileKeys: readonly string[],
  scope: BeforeCloseScope = { teamKey: null },
): Promise<boolean> {
  for (const check of [...checks]) {
    if (!checks.has(check)) continue;
    try {
      if (!(await check(tileKeys, scope))) return false;
    } catch (e) {
      logger.warn("tiles", `a before-close check failed, so the tiles stay: ${String(e)}`);
      return false;
    }
  }
  return true;
}
