// SPDX-License-Identifier: MIT
/**
 * The Layout a window shows, as the registry's `layoutRef`: a group file's `<org>:<file id>`
 * (`groups::shown_in::layout_ref`). A satellite's shell resolves its `layoutRef` back to the
 * team foreground it names, and asks for its repo's Home when it shows nothing.
 *
 * Home is the team's flat foreground (no rail); a named group is its custom rail.
 */
import { layoutFileRef, type LayoutTarget } from "@/shared/stores/layout-store-client";
import { customRailKey, type WorkspaceGroup } from "@/features/viewer/lib/workspace-groups";
import { windowSetLayout } from "@/tauri/commands";

export type ForegroundTarget = Extract<LayoutTarget, { kind: "foreground" }>;

/** `target`'s `layoutRef`. */
export async function layoutRefOf(target: LayoutTarget): Promise<string> {
  const { org, file } = await layoutFileRef(target);
  return `${org}:${file.id}`;
}

/** The team's Home: its flat foreground. */
export const homeTarget = (teamKey: string): ForegroundTarget => ({
  kind: "foreground",
  teamKey,
  railKey: null,
});

/** What a window shows, with its title. */
export interface Shown {
  target: ForegroundTarget;
  name: string;
}

/** The team's Home and named groups, each with the title a window shows for it. */
export function candidates(teamKey: string, groups: readonly WorkspaceGroup[]): Shown[] {
  return [
    { target: homeTarget(teamKey), name: "Home" },
    ...groups.map((g) => ({
      target: { kind: "foreground" as const, teamKey, railKey: customRailKey(g.id) },
      name: g.name,
    })),
  ];
}

/** The candidate `layoutRef` names, or `null` when none does (a deleted group). */
export async function resolveLayoutRef(
  layoutRef: string,
  teamKey: string,
  groups: readonly WorkspaceGroup[],
): Promise<Shown | null> {
  for (const each of candidates(teamKey, groups)) {
    if ((await layoutRefOf(each.target)) === layoutRef) return each;
  }
  return null;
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
