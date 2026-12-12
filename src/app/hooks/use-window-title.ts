// SPDX-License-Identifier: MIT
import { useEffect } from "react";
import { currentWindow } from "@/shared/lib/current-window";
import { useOrgStore } from "@/shared/stores/org-store";
import { logger } from "@/shared/lib/logger";
import { scopeNameOf } from "@/shared/lib/scope-name";

const BASE_TITLE = "CodeSense";

// SF-8 (AC-1): keep the Tauri window title in sync with the open context repo:
// "CodeSense — ‹context repo›" (never a team). Mounted once at the App.tsx top
// level alongside `useWorkspaceViewerSync`. Reads `activeOrgSlug` / `orgs` directly from
// `useOrgStore` so the effect fires the instant the user switches — no waiting on
// `loadAttachmentsMap` or `initWatchedCache`.

export function useWindowTitle(): void {
  const activeOrgSlug = useOrgStore((s) => s.activeOrgSlug);
  const orgs = useOrgStore((s) => s.orgs);

  useEffect(() => {
    const title = computeTitle(activeOrgSlug, orgs);
    currentWindow()
      .setTitle(title)
      .catch((e) => {
        logger.warn("window-title", `setTitle failed: ${e}`);
      });
  }, [activeOrgSlug, orgs]);
}

function computeTitle(
  activeOrgSlug: string | null,
  orgs: Array<{ slug: string; display_name: string }>,
): string {
  if (activeOrgSlug === null) return BASE_TITLE;
  return `${BASE_TITLE} — ${scopeNameOf(activeOrgSlug, orgs)}`;
}
