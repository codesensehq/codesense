// SPDX-License-Identifier: MIT
import { useEffect, useMemo, useState } from "react";

/** How long a bootstrap wait (setup, team preferences, a file listing) runs before it errors. */
export const BOOTSTRAP_DEADLINE_MS = 10_000;

/** Bound bootstrap waiting without changing or cancelling the underlying operation. */
export function useLoadingDeadline(loading: boolean, identity: string): boolean {
  const token = useMemo(() => Symbol(identity), [identity]);
  const [expired, setExpired] = useState<symbol>();
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setExpired(token), BOOTSTRAP_DEADLINE_MS);
    return () => clearTimeout(timer);
  }, [loading, token]);
  return expired === token;
}
