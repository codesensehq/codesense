// SPDX-License-Identifier: MIT
/**
 * The MCP file-area tools' side in the viewer, which the Rust tools send as `tile.*` requests:
 * - `tile.openInFileArea`: `tile_open` with the file-area placement opens a file or an agent in
 *   the area as a nav click does (`openPageInFileArea`): a tab that is one shows, a file a tile on
 *   screen holds is focused there, any other becomes a tab after the shown one. It moves no
 *   keyboard focus.
 * - `tile.send`: the Send verb sends one of the area's tabs to a workspace by name, through the
 *   person's own Send (`sendFileAreaTab`: its placement rules, its undo), and refuses a surface that
 *   only the area holds with the reason the person sees (`sendRefusalOf`, from `globalOnlyReason`).
 * A refusal or a miss throws a message the tool returns as `validation`.
 */
import { getActiveTeamKey } from "@/shared/lib/team-key";
import { useViewerStore } from "@/shared/stores/viewer-store";
import { tileKindOf } from "@/shared/tiling/tile-kinds";

import { useSlotAreas } from "../slots/slot-areas";
import { openPageInFileArea } from "./file-area";
import { sendDestinationsOf, sendFileAreaTab, sendRefusalOf } from "./file-area-send";

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

export function handleFileAreaRequest(op: string, args: Record<string, unknown>): unknown {
  const teamKey = getActiveTeamKey();
  if (!teamKey) throw new Error("no team is open");
  const area = () => useViewerStore.getState().fileArea;
  switch (op) {
    case "tile.openInFileArea": {
      const ref = text(args.ref);
      if (!ref) throw new Error("give the ref of the file to open");
      const kind = tileKindOf(ref);
      if (kind !== "file" && kind !== "agent") {
        throw new Error("the file area holds files and agents: give a file's tile ref");
      }
      if (!openPageInFileArea(teamKey, ref, false)) {
        throw new Error("the file area is not available: tiles are off or main is not a workspace");
      }
      const { tabs, active, hidden } = area();
      return {
        tileKey: ref,
        // A file a tile on screen already holds is shown there, as every open of it is.
        placed: tabs.includes(ref) ? "fileArea" : "tiles",
        shown: active === ref,
        tabs: tabs.length,
        hidden,
      };
    }
    case "tile.send": {
      const key = text(args.ref) ?? area().active;
      if (!key) throw new Error("the file area has no tab to send");
      if (!area().tabs.includes(key)) throw new Error(`${key} is not a tab of the file area`);
      const refusal = sendRefusalOf(key);
      if (refusal) throw new Error(refusal);
      const workspace = text(args.workspace);
      if (!workspace) throw new Error("give the name of the workspace to send it to");
      const rows = sendDestinationsOf(
        useViewerStore.getState(),
        useSlotAreas.getState().bindings,
        teamKey,
      );
      const wanted = workspace.trim().toLowerCase();
      const named = rows.filter(
        (row) => row.label.toLowerCase() === wanted || row.workspaceId === workspace.trim(),
      );
      const choices = rows.map((row) => row.label).join(", ");
      if (named.length === 0) {
        throw new Error(`no workspace named ${workspace}; the choices are: ${choices}`);
      }
      if (named.length > 1) throw new Error(`more than one workspace is named ${workspace}`);
      if (!sendFileAreaTab(teamKey, key, named[0])) {
        throw new Error(`${key} could not be sent to ${named[0].label}`);
      }
      return { tileKey: key, workspace: named[0].label, sent: true };
    }
    default:
      throw new Error(`Unknown tile request ${op}`);
  }
}
