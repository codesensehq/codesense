// SPDX-License-Identifier: MIT
/**
 * Open in New Window for a team's Home: one `window_open` call
 * (`src-tauri/src/windows/open.rs`). `main`'s palette comes here, so the `tiles` flag is checked
 * in one place and each answer shows at most one toast.
 *
 * A workspace opens its team's Home, the file its strip shows in; a workspace's tab grid is no
 * window's show. The registry moves the file to the new window in
 * one transaction once this window lets it go (`hand-off-layout.ts`), so it never shows in two.
 *
 * `{opened}`, `{focused}` (the window that shows it came forward), `{pending}`, `frozen`,
 * `{aborted}` and `flagOff` show nothing. A refusal shows its tile's text: an unsaved edit, a
 * tile already moving, or the terminal check's own text. Every other answer reads
 * "‹name› couldn’t open in a new window". The abort event of an open shows nothing
 * (`move-commands.ts`): this answer does.
 */
import { toast } from "sonner";

import { tilesEnabled } from "@/shared/lib/tiles-enabled";
import { layoutFileRef } from "@/shared/stores/layout-store-client";
import { windowOpen } from "@/tauri/commands";

import { itemName, LAYOUT_ITEM_KIND, type ItemKey } from "./item-key";
import type { WindowOpenResult } from "./window-slice";

export const OPEN_IN_NEW_WINDOW = "Open in New Window";

/** The palette row for `name`. */
export const openInNewWindowRow = (name: string) => `Open ${name} in New Window`;

/** What opens: a team's Home (its flat foreground, `railKey` null), called `name`. */
export interface OpenTarget {
  teamKey: string;
  railKey: null;
  name: string;
}

export function homeTarget(teamKey: string): OpenTarget {
  return { teamKey, railKey: null, name: "Home" };
}

/** What `main`'s palette offers for a team: its Home. */
export function openRows(): { railKey: null; name: string }[] {
  return [{ railKey: null, name: "Home" }];
}

const couldntOpen = (name: string) => `${name} couldn’t open in a new window`;

/** The name a refusal gives: the refused tile's, else the file's. */
function refusedName(key: ItemKey | undefined, name: string): string {
  return key && key.kind !== LAYOUT_ITEM_KIND ? itemName(key) : name;
}

/** The toast `result` shows for the file called `name`, or null for none. */
export function openResultText(result: WindowOpenResult, name: string): string | null {
  if (typeof result === "string") {
    return result === "repoNotAttached" || result === "notFound" ? couldntOpen(name) : null;
  }
  if ("timedOut" in result) return couldntOpen(name);
  if (!("refused" in result)) return null;
  const { key, reason, text } = result.refused;
  if (text) return text;
  switch (reason) {
    case "dirty":
      return `${refusedName(key, name)} has an unsaved edit; finish or discard it first`;
    case "moving":
      return `${refusedName(key, name)} is already moving`;
    default:
      return couldntOpen(name);
  }
}

/** Opens `target` in a new window. `null` when nothing was asked of the registry. */
export async function openInNewWindow(target: OpenTarget): Promise<WindowOpenResult | null> {
  if (!(await tilesEnabled())) return null;
  let result: WindowOpenResult;
  try {
    const { org, file } = await layoutFileRef({
      kind: "foreground",
      teamKey: target.teamKey,
      railKey: target.railKey,
    });
    result = await windowOpen(org, file.id, target.name);
  } catch {
    toast.error(couldntOpen(target.name));
    return null;
  }
  const text = openResultText(result, target.name);
  if (text) toast.error(text);
  return result;
}
