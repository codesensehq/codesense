// SPDX-License-Identifier: MIT
/**
 * The Layout a window shows, as the registry's `layoutRef`: a group file's `<org>:<file id>`
 * (`groups::shown_in::layout_ref`). A satellite's shell resolves its `layoutRef` back to the
 * team foreground it names, and asks for its repo's Home when it shows nothing.
 *
 * Home is the team's flat foreground (no rail), the one Layout a window shows.
 */
import { layoutFileRef, type LayoutTarget } from "@/shared/stores/layout-store-client";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { windowSetLayout } from "@/tauri/commands";

type ForegroundTarget = Extract<LayoutTarget, { kind: "foreground" }>;

/** `target`'s `layoutRef`. */
export async function layoutRefOf(target: LayoutTarget): Promise<string> {
  const { org, file } = await layoutFileRef(target);
  return `${org}:${file.id}`;
}

/** The team's Home: its flat foreground. */
const homeTarget = (teamKey: string): ForegroundTarget => ({
  kind: "foreground",
  teamKey,
  railKey: null,
});

/** What a window shows, with its title. */
export interface Shown {
  target: ForegroundTarget;
  name: string;
}

/** The team's Home when `layoutRef` names it, else `null` (a file no window shows now). */
export async function resolveLayoutRef(layoutRef: string, teamKey: string): Promise<Shown | null> {
  const home: Shown = { target: homeTarget(teamKey), name: "Home" };
  return (await layoutRefOf(home.target)) === layoutRef ? home : null;
}

/** Leaves what `main` shows of `teamKey` when its file opened in a window of its own: Home goes
 *  to the grouped view, which shows the rail the strip has selected. Any other rail is no file a
 *  window shows, so it has nothing to leave. */
export function leaveShown(teamKey: string, railKey: string | null): void {
  if (railKey === null) useViewerStore.getState().setTrayMode(teamKey, "grouped");
}

/** The outcome of a window's ask for its Home: shown, or held by the window `holder`. */
export type HomeAsk =
  | { kind: "shown" }
  | { kind: "elsewhere"; holder: string }
  | { kind: "refused" };

/** Asks the registry for `teamKey`'s Home in window `label`, with `auto`: a refusal focuses
 *  nothing. */
export async function askHome(label: string, teamKey: string): Promise<HomeAsk> {
  const out = await windowSetLayout(label, await layoutRefOf(homeTarget(teamKey)), { auto: true });
  const holder = out.focused ?? out.pending;
  if (holder) return { kind: "elsewhere", holder };
  return out.refused ? { kind: "refused" } : { kind: "shown" };
}
