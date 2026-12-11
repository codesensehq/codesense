// SPDX-License-Identifier: MIT
import { landTile, orgOfTileKey } from "@/features/groups/landing";
import { FOREMAN_AGENT } from "@/shared/lib/foreman-workspace";
import { layoutFileRef } from "@/shared/stores/layout-store-client";
import { WINDOW_PINS_MAX } from "@/shared/stores/window-pins";
import { applyClosed, applyKitOp, KIT_OP_FAILED } from "@/shared/tiling/apply-kit-op";
import type { SavedNode } from "@/shared/tiling/group-file.generated";
import type { KitOp } from "@/shared/tiling/kit-op";
import type { ClosedEntry } from "@/shared/tiling/tile-keys";
import {
  parseMosaicNode,
  serializeMosaicNode,
  type SavedMosaicNode,
} from "@/shared/tiling/mosaic-tree";
import refusals from "@/shared/tiling/verb-refusals.json";
import { canonicalItemKey, itemKeyForTile } from "@/shared/windows/item-key";
import { applyOwnerMap } from "@/shared/windows/owner-map";
import { tabItemOfTile } from "@/shared/windows/tile-tab-item";
import type { GroupFileRef } from "@/tauri/commands";
import { TILES_AGENT_OPENED_EVENT, TILES_PIN_FIRST_EVENT } from "@/tauri/events";

import type { MockEventBus } from "../mock-events";
import type { HandlerRegistry } from "../mock-router";
import { keptInSession } from "../session-kept";
import { prepareAgentLaunch } from "./agents-launch";

/** `?tiles=on`: the tiles release flag is on for the session, as the local setting would set it.
 *  Without it the mock world is tiles off, the classic layout most mock specs are written for;
 *  the app itself starts a fresh install with tiles on (`flags.rs`). */
function isTilesWorld(search: string): boolean {
  return new URLSearchParams(search).get("tiles") === "on";
}

/** `?tilesBottomSlot=on`, or `localStorage['mock.tilesBottomSlot'] === "on"` (set by the
 *  `tiles-bottom-slot-chromium` project, so the tiles specs run with it on unchanged): the bottom
 *  slot's setting reads on, as the local setting would set it. Like the app, it does nothing
 *  outside the tiles world. */
function isBottomSlotWorld(search: string): boolean {
  return isSubFlagWorld(search, "tilesBottomSlot");
}

/** `?tilesMainWorkspace=on`, or `localStorage['mock.tilesMainWorkspace'] === "on"` (set by the
 *  `tiles-main-workspace-chromium` project): main's slot setting reads on, the same way. The app
 *  reads it as off unless the bottom slot is on too. */
function isMainWorkspaceWorld(search: string): boolean {
  return isSubFlagWorld(search, "tilesMainWorkspace");
}

/** `?tilesRightSlot=on`, or `localStorage['mock.tilesRightSlot'] === "on"`: the right slot's
 *  setting reads on, the same way. The app reads it as off unless the bottom slot is on too, so
 *  this world serves the bottom slot's setting on with it. */
function isRightSlotWorld(search: string): boolean {
  return isSubFlagWorld(search, "tilesRightSlot");
}

/** Whether the tiles sub-flag `key` reads on in this world: from the query or the local key. */
function isSubFlagWorld(
  search: string,
  key: "tilesBottomSlot" | "tilesMainWorkspace" | "tilesRightSlot",
): boolean {
  if (!isTilesWorld(search)) return false;
  if (new URLSearchParams(search).get(key) === "on") return true;
  try {
    return globalThis.localStorage?.getItem(`mock.${key}`) === "on";
  } catch {
    return false;
  }
}

interface Head {
  rev: number;
  tree: SavedMosaicNode | null;
  /** What closed or was minimized, newest last, as the group file keeps it. */
  closed?: readonly ClosedEntry[];
}

/** What a `group` hub view holds: the file's head as one row, keyed as the window watches it. */
const groupView = (viewKey: string, head: Head | undefined) => ({
  topic: "group",
  viewKey,
  rev: head?.rev ?? 0,
  snapshot: head
    ? [{ id: viewKey, file: { rev: head.rev, root: head.tree, closed: head.closed ?? [] } }]
    : [],
  total: head ? 1 : 0,
});

/**
 * The tiles flag and the group store. Outside the tiles world the flag reads off, so the app is
 * today's app. In it, each group file starts unwritten; a commit on the head applies its kit ops
 * and moves the rev on, and a commit on an older rev is a conflict, as the host's store answers.
 * A window's pins are kept for the page's life.
 *
 * `window.__mockGroups.write(teamKey, root)` writes a team's foreground file as another writer
 * (an agent) would, and the window hears it through the hub's `group` topic;
 * `window.__mockGroups.rev(teamKey)` reads the file's revision, which every write and commit moves.
 * `window.__mockGroups.liveIn(tileKey, label, number)` puts a tile's live body in another window,
 * numbered `number`, as the window registry would once it moves tile bodies.
 * `window.__mockGroups.agentOpen(teamKey, {ref, caller, agent})` runs an agent's `tile_open` on a
 * team's foreground file: it lands the tile by the landing rule, writes it as a store delta, and
 * sends the window `tiles:agent-opened`, or `tiles:pin-first` when the ref needs a pin first.
 */
export function tilesHandlers(search: string, events: MockEventBus) {
  const on = isTilesWorld(search);
  // The group files, kept through a reload with `?persist=session`, as the context repo keeps them.
  const kept = keptInSession<Record<string, Head>>(search, "group-files");
  const heads = new Map<string, Head>(Object.entries(kept?.read() ?? {}));
  const setHead = (key: string, head: Head) => {
    heads.set(key, head);
    kept?.write(Object.fromEntries(heads));
  };
  let pins: string[] = [];
  const viewKeyOf = (org: unknown, file: unknown) => `${org}:${(file as { id: string }).id}`;

  const handlers: HandlerRegistry = {
    tiles_enabled: () => on,
    // The mock renderer is never over the watchdog's memory ceiling.
    renderer_memory_pressure_state: () => false,
    group_reveal: () => null,
    group_read: (args) => heads.get(viewKeyOf(args.org, args.file)) ?? null,
    group_commit: (args) => {
      const key = viewKeyOf(args.org, args.file);
      const head = heads.get(key) ?? { rev: 0, tree: null };
      if (args.baseRev !== head.rev) return { conflict: { currentRevision: head.rev } };
      let tree = parseMosaicNode(head.tree);
      let closed = head.closed ?? [];
      for (const op of args.ops as KitOp[]) {
        const next = applyKitOp(tree, op);
        if (next === KIT_OP_FAILED) return { conflict: { currentRevision: head.rev } };
        tree = next;
        closed = applyClosed(closed, op);
      }
      setHead(key, { rev: head.rev + 1, tree: serializeMosaicNode(tree), closed });
      return { rev: head.rev + 1 };
    },
    notes_tile_follow: () => 0,
    window_pins_read: () => pins,
    window_pins_write: (args) => {
      if (!on) return { refused: "flag-off" };
      if ((args.keys as string[]).length > WINDOW_PINS_MAX) return { refused: "full" };
      pins = (args.keys as string[]).slice();
      return { ok: true };
    },
  };

  /** The hub's `group` view of a file, or undefined for any other topic. */
  const subscribe = (args: Record<string, unknown>) =>
    args.topic === "group"
      ? groupView(String(args.viewKey), heads.get(String(args.viewKey)))
      : undefined;

  if (on) {
    // `?foreman=fails`: the Foreman's launch fails, as it does on a Mac without Claude.
    if (new URLSearchParams(search).get("foreman") === "fails") {
      handlers.agent_launch_prepare = (args) => {
        const reference = String(args.agentKey ?? "");
        if (reference.endsWith(`/${FOREMAN_AGENT}`)) throw new Error("Claude isn't installed");
        return prepareAgentLaunch(args);
      };
    }
    const write = async (teamKey: string, root: SavedMosaicNode | null) => {
      const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey: null });
      const viewKey = viewKeyOf(org, file);
      const head = { rev: (heads.get(viewKey)?.rev ?? 0) + 1, tree: root };
      publish(viewKey, head);
    };
    const publish = (viewKey: string, head: Head) => {
      setHead(viewKey, head);
      const { snapshot } = groupView(viewKey, head);
      events.emit("codesense:delta", {
        topic: "group",
        viewKey,
        rev: head.rev,
        upserts: snapshot,
        removes: [],
      });
    };
    const agentOpen = async (
      teamKey: string,
      open: { ref: string; caller: string | null; agent: string },
    ) => {
      const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey: null });
      const viewKey = viewKeyOf(org, file);
      const head = heads.get(viewKey) ?? { rev: 0, tree: null };
      const landed = landTile({
        tree: head.tree as SavedNode | null,
        ref: open.ref,
        fileOrg: org,
        caller: open.caller,
        pins,
      });
      const base = { org, groupId: file.id, tileKey: open.ref, agent: open.agent };
      if ("refused" in landed) {
        events.emit(TILES_PIN_FIRST_EVENT, { ...base, repo: orgOfTileKey(open.ref) });
        return "pinFirst";
      }
      if (landed.landing === "existing") return "existing";
      let tree = parseMosaicNode(head.tree);
      for (const op of landed.ops) {
        const next = applyKitOp(tree, op);
        if (next !== KIT_OP_FAILED) tree = next;
      }
      const rev = head.rev + 1;
      publish(viewKey, { rev, tree: serializeMosaicNode(tree) });
      events.emit(TILES_AGENT_OPENED_EVENT, { ...base, landing: landed.landing, rev });
      return landed.landing;
    };
    const rev = async (teamKey: string) => {
      const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey: null });
      return heads.get(viewKeyOf(org, file))?.rev ?? 0;
    };
    // Window numbers by label, read through `window_get_slice`; `main` is window 1. `bodies` is
    // the registry's owner map: the canonical key of a tile's body holder → the window holding it.
    // A frame tile (a dashboard, file or story page) is held by its `tab` item, as the owner gate
    // reads it (`bodyHolder`).
    const numbers = new Map([["main", 1]]);
    const bodies: Record<string, string> = {};
    handlers.window_get_slice = (args) => ({
      label: String(args.label),
      kind: args.label === "main" ? "main" : "satellite",
      version: 1,
      layoutRef: null,
      items: [],
      pending: false,
      owners: { ...bodies },
      number: numbers.get(String(args.label)) ?? null,
    });
    const liveIn = (tileKey: string, label: string, number: number) => {
      numbers.set(label, number);
      const key = itemKeyForTile(tileKey, new Map()) ?? tabItemOfTile(tileKey);
      if (key) bodies[canonicalItemKey(key)] = label;
      applyOwnerMap({ ...bodies });
    };
    // Each window's `layoutRef`, as the registry holds it. `group_show` reads it as Rust's
    // `shown_in::show` does: refused, naming the window, while another window shows the file.
    const layouts = new Map<string, string>();
    handlers.group_show = (args) => {
      const layout = `${String(args.org)}:${(args.file as GroupFileRef).id}`;
      const holder = [...layouts].find(([label, held]) => label !== "main" && held === layout);
      if (holder) {
        const number = numbers.get(holder[0]);
        return {
          status: "refused",
          reason: "shownIn",
          message: refusals.shownIn.text,
          ...(number === undefined ? {} : { fix: { windows: [number] } }),
        };
      }
      layouts.set("main", layout);
      return { status: "ok", result: { layoutRef: layout } };
    };
    /** Puts `teamKey`'s layout file in the window `label`, numbered `number`; returns its ref. */
    const showIn = async (teamKey: string, label: string, number: number) => {
      const ref = await layoutFileRef({ kind: "foreground", teamKey, railKey: null });
      numbers.set(label, number);
      layouts.set(label, `${ref.org}:${ref.file.id}`);
      return ref;
    };
    Object.assign(window, { __mockGroups: { write, rev, liveIn, showIn, agentOpen } });
  }

  const rightSlot = isRightSlotWorld(search);
  const bottomSlot = rightSlot || isBottomSlotWorld(search);
  const mainWorkspace = isMainWorkspaceWorld(search);
  /** The saved settings the prefs hub serves, with each slot's setting on in its world. */
  const prefs = (state: Record<string, unknown>): Record<string, unknown> => {
    if (!bottomSlot && !mainWorkspace) return state;
    const viewer = (state.viewer ?? {}) as Record<string, unknown>;
    const settings = (viewer.settings ?? {}) as Record<string, unknown>;
    const on = {
      ...(bottomSlot ? { tilesBottomSlot: true } : {}),
      ...(mainWorkspace ? { tilesMainWorkspace: true } : {}),
      ...(rightSlot ? { tilesRightSlot: true } : {}),
    };
    return { ...state, viewer: { ...viewer, settings: { ...settings, ...on } } };
  };

  return { handlers, subscribe, prefs };
}
