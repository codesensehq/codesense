// SPDX-License-Identifier: MIT
import type { GroupEdit, WorkspaceGroup } from "@/features/viewer/lib/workspace-groups";
import { layoutFileRef } from "@/shared/stores/layout-store-client";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { applyKitOp, KIT_OP_FAILED } from "@/shared/tiling/apply-kit-op";
import type { KitOp } from "@/shared/tiling/kit-op";
import {
  parseMosaicNode,
  serializeMosaicNode,
  type SavedMosaicNode,
} from "@/shared/tiling/mosaic-tree";
import { setTileOwners } from "@/shared/tiling/tile-owners";
import refusals from "@/shared/tiling/verb-refusals.json";
import type { GroupFileRef } from "@/tauri/commands";

import type { MockEventBus } from "../mock-events";
import type { HandlerRegistry } from "../mock-router";

/** `?tiles=on`: the tiles release flag is on for the session, as the local setting would set it. */
function isTilesWorld(search: string): boolean {
  return new URLSearchParams(search).get("tiles") === "on";
}

interface Head {
  rev: number;
  tree: SavedMosaicNode | null;
}

/** What a `group` hub view holds: the file's head as one row, keyed as the window watches it. */
const groupView = (viewKey: string, head: Head | undefined) => ({
  topic: "group",
  viewKey,
  rev: head?.rev ?? 0,
  snapshot: head ? [{ id: viewKey, file: { rev: head.rev, root: head.tree } }] : [],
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
 */
export function tilesHandlers(search: string, events: MockEventBus) {
  const on = isTilesWorld(search);
  const heads = new Map<string, Head>();
  let pins: string[] = [];
  const viewKeyOf = (org: unknown, file: unknown) => `${org}:${(file as { id: string }).id}`;

  const handlers: HandlerRegistry = {
    tiles_enabled: () => on,
    // The mock renderer is never over the watchdog's memory ceiling.
    renderer_memory_pressure_state: () => false,
    group_read: (args) => heads.get(viewKeyOf(args.org, args.file)) ?? null,
    group_commit: (args) => {
      const key = viewKeyOf(args.org, args.file);
      const head = heads.get(key) ?? { rev: 0, tree: null };
      if (args.baseRev !== head.rev) return { conflict: { currentRevision: head.rev } };
      let tree = parseMosaicNode(head.tree);
      for (const op of args.ops as KitOp[]) {
        const next = applyKitOp(tree, op);
        if (next === KIT_OP_FAILED) return { conflict: { currentRevision: head.rev } };
        tree = next;
      }
      heads.set(key, { rev: head.rev + 1, tree: serializeMosaicNode(tree) });
      return { rev: head.rev + 1 };
    },
    window_pins_read: () => pins,
    window_pins_write: (args) => {
      if (!on) return { refused: "flag-off" };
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
    const write = async (teamKey: string, root: SavedMosaicNode | null) => {
      const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey: null });
      const viewKey = viewKeyOf(org, file);
      const head = { rev: (heads.get(viewKey)?.rev ?? 0) + 1, tree: root };
      heads.set(viewKey, head);
      const { snapshot } = groupView(viewKey, head);
      events.emit("codesense:delta", {
        topic: "group",
        viewKey,
        rev: head.rev,
        upserts: snapshot,
        removes: [],
      });
    };
    const rev = async (teamKey: string) => {
      const { org, file } = await layoutFileRef({ kind: "foreground", teamKey, railKey: null });
      return heads.get(viewKeyOf(org, file))?.rev ?? 0;
    };
    // Window numbers by label, read through `window_get_slice`; `main` is window 1.
    const numbers = new Map([["main", 1]]);
    const bodies: Record<string, string> = {};
    handlers.window_get_slice = (args) => ({
      label: String(args.label),
      kind: args.label === "main" ? "main" : "satellite",
      version: 1,
      layoutRef: null,
      items: [],
      pending: false,
      owners: {},
      number: numbers.get(String(args.label)) ?? null,
    });
    const liveIn = (tileKey: string, label: string, number: number) => {
      numbers.set(label, number);
      bodies[tileKey] = label;
      setTileOwners({ ...bodies });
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
    // A team's named groups, edited as the host's `workspace_group_edit` edits them, from the
    // groups the window holds.
    let made = 0;
    handlers.workspace_group_edit = (args) => {
      const teamKey = String(args.teamKey);
      const edit = args.edit as GroupEdit;
      const state = useViewerStore.getState();
      let groups = (state.customGroupsByTeam[teamKey] ?? []).map((g) => ({ ...g }));
      const revision = (state.workspaceGroupVersionsByTeam[teamKey] ?? 0) + 1;
      const without = (ids: readonly string[]) =>
        groups.map((g) => ({ ...g, workspaceIds: g.workspaceIds.filter((w) => !ids.includes(w)) }));
      let group: WorkspaceGroup | undefined;
      switch (edit.action) {
        case "create":
          group = { id: `mock-${++made}`, name: edit.name, workspaceIds: edit.workspaceIds ?? [] };
          groups = [...without(group.workspaceIds), group];
          break;
        case "rename":
          groups = groups.map((g) => (g.id === edit.groupId ? { ...g, name: edit.name } : g));
          break;
        case "set_members":
          groups = without(edit.workspaceIds).map((g) =>
            g.id === edit.groupId ? { ...g, workspaceIds: edit.workspaceIds } : g,
          );
          break;
        case "add":
          groups = without([edit.workspaceId]).map((g) =>
            g.id === edit.groupId
              ? { ...g, workspaceIds: [...g.workspaceIds, edit.workspaceId] }
              : g,
          );
          break;
        case "remove":
          groups = without([edit.workspaceId]);
          break;
        case "delete":
          group = groups.find((g) => g.id === edit.groupId);
          groups = groups.filter((g) => g.id !== edit.groupId);
          break;
        case "restore":
          groups = [...groups.slice(0, edit.index), edit.group, ...groups.slice(edit.index)];
          break;
      }
      return { status: "ok", ...(group ? { group } : {}), teamKey, groups, revision };
    };
    Object.assign(window, { __mockGroups: { write, rev, liveIn, showIn } });
  }

  return { handlers, subscribe };
}
