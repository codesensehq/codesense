// SPDX-License-Identifier: MIT
/**
 * The bodies of the tab kinds a tile renders by key: a dashboard, a story page, a diff, Notes, the
 * Inbox, an agent, a workspace's Party room, a page and a Browser tab. A file's body and a shell's are not here: an HTML
 * file is the host's own doc body, other files come later, and a shell is the host's own terminal
 * body.
 */
import type { ReactNode } from "react";

import { BrowserTileBody } from "@/features/browser/components/browser-tile-body";
import { PartyTileBody } from "@/features/inbox/components/party-tile-body";
import { AgentProblemGate } from "@/features/viewer/components/agent-problem-gate";
import { DiffTileBody } from "@/features/viewer/components/diff-tile-body";
import { PageTileBody } from "@/features/viewer/components/page-tile-body";
import { StoryTileBody } from "@/features/viewer/components/story-tile-body";
import { tileKindOf, type TileKind } from "@/shared/tiling/tile-kinds";
import type { TileBodyContext } from "@/shared/tiling/tile-host";
import type { FrameTeam } from "@/tauri/commands";

import { ScratchSlotBody } from "../right-pane/builtin-panels";
import { DashboardTileBody, InboxTileBody } from "../slots/dashboard-tile-body";

/** Where a content body first mounted: the org root and team on screen then. A body keeps it,
 *  so no team or org switch moves it. */
export interface TilePlace {
  orgRoot: string;
  team: FrameTeam | null;
}

export interface TileBodyKind {
  kind: TileKind;
  matches(key: string): boolean;
  Body(props: { tileKey: string; context: TileBodyContext; place: TilePlace }): ReactNode;
  skeleton: ReactNode;
}

const skeleton = (kind: TileKind) => (
  <div data-tile-skeleton={kind} className="h-full w-full bg-muted/40" />
);

const ofKind = (kind: TileKind) => (key: string) => tileKindOf(key) === kind;

export const tileBodyKinds: readonly TileBodyKind[] = [
  {
    kind: "dashboard",
    matches: ofKind("dashboard"),
    Body: DashboardTileBody,
    skeleton: skeleton("dashboard"),
  },
  { kind: "story", matches: ofKind("story"), Body: StoryTileBody, skeleton: skeleton("story") },
  { kind: "diff", matches: ofKind("diff"), Body: DiffTileBody, skeleton: skeleton("diff") },
  {
    kind: "notes",
    matches: ofKind("notes"),
    // A column the tile's height, as the right pane's section is: the panel grows into it with
    // `flex-1 min-h-0`, so its note scrolls inside the tile instead of growing past it.
    Body: ({ tileKey }) => (
      <div className="flex h-full min-h-0 flex-col">
        <ScratchSlotBody panelId={`tile:${tileKey}`} />
      </div>
    ),
    skeleton: skeleton("notes"),
  },
  { kind: "inbox", matches: ofKind("inbox"), Body: InboxTileBody, skeleton: skeleton("inbox") },
  // An agent's chat over its parked terminal, or a headless agent's run output.
  { kind: "agent", matches: ofKind("agent"), Body: AgentProblemGate, skeleton: skeleton("agent") },
  // A workspace's chat room, its Party.
  { kind: "party", matches: ofKind("party"), Body: PartyTileBody, skeleton: skeleton("party") },
  // A page the viewer drew as a tab (Settings, Agents, …), by its virtual path.
  { kind: "page", matches: ofKind("page"), Body: PageTileBody, skeleton: skeleton("page") },
  // A web page, drawn by the browser engine over the body's stage.
  {
    kind: "browser",
    matches: ofKind("browser"),
    Body: BrowserTileBody,
    skeleton: skeleton("browser"),
  },
];
