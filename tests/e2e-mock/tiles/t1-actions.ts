// SPDX-License-Identifier: MIT
import { fixtureRefs, leaf, split, type SavedNode, type TileHostPage } from "./fixtures/tile-host";

/**
 * The tile gestures a live body must survive, as one table every tile spec walks. Each row runs
 * one gesture through the kit's own ops on the tile host harness and names the keys it adds, so
 * a spec can tell an expected new body from one that moved. Later stories append their rows.
 *
 * e2e-mock has no `group_read` or `group_commit` handler, so the re-seed rows write the layout
 * slice directly, as the client does with the head it read.
 */

export interface TileAction {
  name: string;
  /** Keys whose body this step mounts for the first time. */
  adds: string[];
  run(host: TileHostPage): Promise<void>;
}

/** Another team's doc and agent, from the leaf-key fixture rather than typed here. The harness
 *  window belongs to no team, so any of the fixture's docs is another team's. */
export const OTHER_DOC = fixtureRefs("doc:")[0];
export const OTHER_AGENT = fixtureRefs("agent:").find(
  (key) => !key.startsWith("agent:acme:core/"),
)!;

/** A pin on the right bar: its body mounts for the bar only, and shows docked beside the tiles. */
export const PIN_KEY = "notes:scratch";

/** The story pages the workspace-switch row lays out. */
export const STORY_PAGES = ["story-page:t1a", "story-page:t1b"];

/** The tile only the other named group holds, in the group-switch row. */
export const GROUP_ONLY_KEY = "ws-g";

/** The tree every walk starts from. */
export const T1_TREE: SavedNode = split("row", [
  leaf("ws-a"),
  split("column", [leaf("ws-b"), leaf("ws-c")]),
]);

export const T1_ACTIONS: TileAction[] = [
  {
    name: "resize",
    adds: [],
    run: async (host) => {
      await host.call("sizes", [], [30, 70]);
      await host.call("width", 700);
      await host.call("width", 1000);
    },
  },
  {
    name: "divider drag",
    adds: [],
    run: (host) => host.dragDivider(0, 80),
  },
  {
    name: "sibling close",
    adds: [],
    run: (host) => host.call("close", "ws-c").then(() => {}),
  },
  {
    name: "move",
    adds: [],
    run: (host) => host.call("move", "ws-a", "ws-b", "column", "after").then(() => {}),
  },
  {
    name: "re-tab",
    adds: ["ws-a2"],
    run: async (host) => {
      await host.call("tabs", "ws-b", ["ws-b", "ws-a2"], "ws-a2");
      await host.loaded("ws-a2");
      await host.call("tabs", "ws-b", ["ws-b", "ws-a2"], "ws-b");
    },
  },
  {
    name: "split",
    adds: ["ws-d"],
    run: async (host) => {
      await host.call("split", "ws-b", "row", "after", "ws-d");
      await host.loaded("ws-d");
    },
  },
  {
    name: "expand and restore",
    adds: [],
    run: async (host) => {
      await host.call("zoom", [0]);
      await host.call("zoom", null);
    },
  },
  {
    name: "hide",
    adds: [],
    run: async (host) => {
      await host.call("close", "ws-d");
      await host.call("append", "ws-d");
    },
  },
  {
    name: "nav collapse",
    adds: [],
    run: async (host) => {
      await host.call("nav", false);
      await host.call("nav", true);
    },
  },
  {
    name: "fold to a rail and back",
    adds: [],
    run: async (host) => {
      await host.call("floor", true);
      // Too narrow for the floor even with the nav folded: the smallest tile folds to a rail.
      await host.call("width", 450);
      await host.call("width", 1000);
      await host.call("floor", false);
    },
  },
  {
    name: "open another team's doc beside",
    adds: [OTHER_DOC],
    run: async (host) => {
      await host.call("split", "ws-b", "row", "after", OTHER_DOC);
      await host.loaded(OTHER_DOC);
    },
  },
  {
    // An agent tile's Chat | CLI flip there and back, with the platform's chord. Over the probes
    // it must disturb no body; the agent tile spec runs it over an agent in the app.
    name: "⌘I there and back",
    adds: [],
    run: async (host) => {
      await host.flip();
      await host.flip();
    },
  },
  {
    name: "re-seed with equal keys",
    adds: [],
    run: (host) => host.call("reseed").then(() => {}),
  },
  {
    name: "another writer's rev adds a leaf",
    adds: [OTHER_AGENT],
    run: async (host) => {
      await host.call("grow", OTHER_AGENT);
      await host.loaded(OTHER_AGENT);
    },
  },
  // The tiles' drag: each drop runs the op the drop handler runs (`dropAt`, `moveTab`). ws-b's
  // tile holds ws-a2 as its second tab since the re-tab row.
  {
    name: "drag a tab onto a tile's centre to join",
    adds: [],
    run: (host) =>
      host
        .call("drop", { kind: "tab", cell: "ws-b", key: "ws-a2" }, "ws-a", "center")
        .then(() => {}),
  },
  {
    name: "drag a tab along its bar",
    adds: [],
    run: (host) => host.call("reorder", "ws-a", "ws-a2", 0).then(() => {}),
  },
  {
    name: "pull a tab off onto its own tile's edge",
    adds: [],
    run: (host) =>
      host
        .call("drop", { kind: "tab", cell: "ws-a", key: "ws-a2" }, "ws-a", "right")
        .then(() => {}),
  },
  {
    name: "drag a tile onto a centre to swap",
    adds: [],
    run: (host) =>
      host.call("drop", { kind: "tile", cell: "ws-a2" }, "ws-d", "center").then(() => {}),
  },
  {
    name: "drag a tile onto an edge",
    adds: [],
    run: (host) =>
      host.call("drop", { kind: "tile", cell: "ws-a2" }, "ws-b", "left").then(() => {}),
  },
  // The tab and tile menus' moves, and the palette's, each the op the menus commit
  // (`menuDropOf`). ws-a is a tile of one tab since the drag rows.
  {
    name: "a tab's Move to another tile",
    adds: [],
    run: (host) =>
      host
        .call("menuMove", "ws-a", { kind: "tab", key: "ws-a" }, { tileId: "ws-b", side: "center" })
        .then(() => {}),
  },
  {
    name: "a tab's Split Right",
    adds: [],
    run: (host) =>
      host
        .call("menuMove", "ws-b", { kind: "tab", key: "ws-a" }, { tileId: "ws-b", side: "right" })
        .then(() => {}),
  },
  {
    name: "a tile's Move to another tile",
    adds: [],
    run: (host) =>
      host
        .call("menuMove", "ws-a", { kind: "tile" }, { tileId: "ws-b", side: "center" })
        .then(() => {}),
  },
  {
    name: "a tab's Split Down",
    adds: [],
    run: (host) =>
      host
        .call("menuMove", "ws-b", { kind: "tab", key: "ws-a" }, { tileId: "ws-b", side: "bottom" })
        .then(() => {}),
  },
  {
    name: "a tile's Move to beside another",
    adds: [],
    run: (host) =>
      host
        .call("menuMove", "ws-a", { kind: "tile" }, { tileId: "ws-d", side: "left" })
        .then(() => {}),
  },
  // A tile's Swap with ▸ and ⌃⌥⌘+arrow, then Even out sizes and ⌥⌘=: each the kit op the
  // menu row and its key commit.
  {
    name: "a tile's Swap with another",
    adds: [],
    run: (host) => host.call("swap", "ws-a", "ws-b").then(() => {}),
  },
  {
    name: "even out sizes",
    adds: [],
    run: (host) => host.call("evenOut").then(() => {}),
  },
  // ⌃⇧⌘←/→ and its tab ⋯ row: the tile spans its row, the tiles beside it hidden, and back.
  {
    name: "full width and back",
    adds: [],
    run: async (host) => {
      await host.call("view", "ws-a", "width");
      await host.call("view", null);
    },
  },
  // Close tile and ⌥⇧⌘W: every tab of the tile closes and the tile beside takes its space; the
  // tile comes back as a hidden one does.
  {
    name: "a tile's Close tile",
    adds: [],
    run: async (host) => {
      await host.call("closeTile", "ws-d");
      await host.call("append", "ws-d");
    },
  },
  // ⌥⌘Z and ⌥⇧⌘Z: a closed tile comes back where it was, goes again on redo, and comes back.
  {
    name: "undo and redo a layout step",
    adds: [],
    run: async (host) => {
      await host.call("closeTile", "ws-d");
      await host.call("undo");
      await host.call("redo");
      await host.call("undo");
    },
  },
  {
    // The right bar docks beside the tiles and narrows them; its body is drawn from the tiles'
    // own layer, so opening and closing it remounts no body, the pin's included.
    name: "show a pin in the docked bar and close it",
    adds: [PIN_KEY],
    run: async (host) => {
      await host.call("pin", PIN_KEY);
      await host.call("openPin", PIN_KEY);
      await host.loaded(PIN_KEY);
      await host.call("closePin");
      await host.call("openPin", PIN_KEY);
      await host.call("closePin");
    },
  },
  {
    // Through the app's own open: story A's workspace is ws-b, story B's ws-d. Switching back to
    // A lays out nothing, as its page is already on screen.
    name: "switch to another story workspace and back",
    adds: STORY_PAGES,
    run: async (host) => {
      const [pageA, pageB] = STORY_PAGES;
      if ((await host.call("openStory", "t1a", "ws-b")) !== "built-in") throw new Error("A");
      await host.loaded(pageA);
      if ((await host.call("openStory", "t1b", "ws-d")) !== "built-in") throw new Error("B");
      await host.loaded(pageB);
      if ((await host.call("openStory", "t1a", "ws-b")) !== null) throw new Error("back to A");
    },
  },
  {
    // A named group's switch, through the store's own switch, is one write of the group's tree:
    // ws-b is in both views and keeps its body, and going back shows the tiles as they were.
    name: "switch group and back",
    adds: [GROUP_ONLY_KEY],
    run: async (host) => {
      const group = split("column", [leaf("ws-b"), leaf(GROUP_ONLY_KEY)]);
      await host.call("switchGroup", " group:t1", group);
      await host.loaded(GROUP_ONLY_KEY);
      await host.call("switchGroup", null);
    },
  },
];

/** Every key a walk of `T1_ACTIONS` shows, beyond `T1_TREE`'s. */
export const T1_LATER_KEYS = [...new Set(T1_ACTIONS.flatMap((action) => action.adds))];
