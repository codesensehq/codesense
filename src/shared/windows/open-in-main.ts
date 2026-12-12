// SPDX-License-Identifier: MIT
/**
 * `main`'s side of `window_open_in_main`: a satellite holds one item, so an open from its
 * dashboard (a link, open as tab, a cross-team link) comes here. Rust has checked the team and
 * resolved the path inside its content root, and has shown `main`; this opens the file as
 * `main`'s own open would, switching to the team when it isn't the active one. A file a
 * satellite holds focuses that satellite (the viewer store's guard).
 *
 * `edit` applies only when the opened path is then `main`'s active tab, so it never lands on
 * another file.
 */
import type { UnlistenFn } from "@tauri-apps/api/event";
import { toast } from "sonner";

import { switchContext } from "@/features/viewer/lib/context-switch";
import { logger } from "@/shared/lib/logger";
import { openFileInTeam } from "@/shared/lib/open-file-in-team";
import { parseTeamKey } from "@/shared/lib/parse-team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";

import { itemKeyForTab, itemName } from "./item-key";
import { listenScoped } from "./listen-scoped";

/** From Rust to `main`: open a satellite's file. */
const OPEN_IN_MAIN_EVENT = "window:open-in-main";

export interface OpenInMain {
  /** The team key. */
  team: string;
  /** The file, inside the team's content root. */
  path: string;
  edit: boolean;
  openInNewTab: boolean;
  hash: string | null;
}

export function onOpenInMain(open: OpenInMain): void {
  const { orgSlug: org, teamName: team } = parseTeamKey(open.team);
  if (!team) return;
  try {
    openFileInTeam(
      { org, team, path: open.path },
      {
        newTab: open.openInNewTab,
        ...(open.hash ? { hash: open.hash } : {}),
        switchTeam: (teamKey) => switchContext({ teamKey }, "nav"),
      },
    );
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("unavailable:")) {
      const name = itemName(itemKeyForTab(open.team, open));
      toast.error(`Couldn’t open ${name}: its context repo isn’t available`);
    } else {
      logger.warn("windows", `open from another window failed: ${String(e)}`);
    }
    return;
  }
  const viewer = useViewerStore.getState();
  if (open.edit && viewer.activeTab[open.team] === open.path) {
    viewer.requestEditActiveFile(open.team);
  }
}

/** Listens in `main` for the opens satellites send it. */
export function listenForOpenInMain(): Promise<UnlistenFn> {
  return listenScoped<OpenInMain>(OPEN_IN_MAIN_EVENT, "main-only", (event) =>
    onOpenInMain(event.payload),
  );
}
