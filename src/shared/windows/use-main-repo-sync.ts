// SPDX-License-Identifier: MIT
/**
 * Tells the window registry which context repo `main` is on: each time the active org changes
 * to a slug, `window_set_repo("main", slug)`. A satellite opened later takes `main`'s repo, and
 * a satellite whose saved entry named no repo adopts it.
 */
import { useEffect } from "react";

import { MAIN_WINDOW_LABEL } from "@/shared/lib/current-window";
import { logger } from "@/shared/lib/logger";
import { useOrgStore } from "@/shared/stores/org-store";
import { windowSetRepo } from "@/tauri/commands";

export function useMainRepoSync(): void {
  const slug = useOrgStore((s) => s.activeOrgSlug);
  useEffect(() => {
    if (slug === null) return;
    windowSetRepo(MAIN_WINDOW_LABEL, slug)
      .then((refused) => {
        if (refused) logger.warn("windows", `main's repo ${slug} not set: ${refused}`);
      })
      .catch((e: unknown) => logger.warn("windows", `window_set_repo failed: ${String(e)}`));
  }, [slug]);
}
