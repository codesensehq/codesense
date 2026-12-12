# Tiling kit

One tree, one renderer and one drop-zone rule for every tile kind: the
workspace mosaic, a workspace's tab grid, and any surface that tiles terminals,
agents or docs side by side. Import everything from `@/shared/tiling`.

The kit knows nothing about what fills a tile. It imports nothing from
`features/**` or `shared/stores/**` and never reads a team key;
`tiling-kit.guard.test.ts` fails if that changes, or if a second definition of
`MosaicNode`, `EDGE_BANDS`, `resolveZoneAt` or `TileDropSide` appears outside
the kit.

## The tree

```ts
type MosaicNode =
  | { kind: "leaf"; id: string }
  | { kind: "split"; axis: "row" | "column"; children: MosaicNode[]; sizes: number[] };
```

A split has two or more children and one percent size per child, summing
to 100. Every op is pure and returns a new tree:

| Op                                                 | Does                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------ |
| `seedTreeFromFlat(ids, axis, sizes?)`              | One flat split (or a leaf, or null).                               |
| `buildPresetTree(preset, ids, maxCols?, maxRows?)` | The even `columns`, `rows` or `grid` arrangement.                  |
| `reconcilePresetTree(saved, preset, ids, …)`       | The preset tree, keeping a saved resize that still fits.           |
| `splitAt(tree, target, axis, side, id)`            | Put a new leaf beside `target`.                                    |
| `moveLeaf(tree, id, target)`                       | Move a leaf to another tile's edge.                                |
| `appendLeaf(tree, id)`                             | Add a leaf at the end of the root, evening the root.               |
| `pruneLeaf(tree, id)`                              | Remove a leaf; a split left with one child collapses.              |
| `pruneLeafToNeighbour(tree, id)`                   | Remove a leaf; the sibling beside it takes its share.              |
| `restoreLeaf(tree, place, id)`                     | Put a leaf back at its `LeafPlace`; null when that no longer fits. |
| `reconcileMosaic(tree, liveIds)`                   | Prune leaves that are gone, append live ones that are missing.     |
| `replaceLeafWorkspaceId(tree, old, next)`          | Put another id in a leaf's place.                                  |
| `swapLeaves(tree, a, b)`                           | Exchange two leaves' places, keeping every size.                   |
| `setNodeSizes(tree, path, sizes)`                  | Commit one split's sizes.                                          |
| `evenSizes(tree, path?)`                           | Even out one split, or every split with no path.                   |

Readers: `leafId`, `leafWorkspaceIds`, `findLeafPath`, `leafPlace`, `sameMosaicStructure`,
`placementChangesLayout`, `balancedColsRows` and `clampedGridShape`.

### Identity

Every op keeps each subtree it doesn't touch by reference (`===`), and a call
that changes nothing returns its input: equal sizes, a move onto the edge a
tile already holds, swapping or replacing an id with itself, an absent id, an
id already placed, an already even split. A store can compare by reference to
skip a write, and the renderer redraws only what changed.

## Leaf ids

A leaf's `id` is opaque: a workspace id, a terminal tab id, an
`agent:<org>:<team>/<name>` or `doc:<org>:<team>/<path>` id from any team of
any org. The kit passes it through untouched; read it with `leafId`.

Saved state goes through one parse and one serializer:

- `parseMosaicNode(value)` reads a leaf's `workspaceId`, then its `id`. When
  both are set and differ, `workspaceId` wins. A leaf with neither is dropped,
  and its split keeps the other children (sizes renormalized) or becomes its
  one remaining child. A split whose leaves all have neither key is pruned from
  its parent the same way, so the top-level value is `null` only when no leaf
  survives. Any other malformed node makes the whole value `null`.
- `serializeMosaicNode(tree)` writes both `id` and `workspaceId` on every
  leaf, so a build that only reads `workspaceId` still opens the layout.

## Rendering

```tsx
<MosaicView
  node={tree}
  renderLeaf={renderLeaf}
  onSizesCommit={(path, sizes, cause) => setSizes(path, sizes, cause)}
  zoomPath={zoomPath}
  minSizePx={{ row: 240, column: 120 }}
/>
```

`cause` says what moved the divider: `"release"` for a drag let go, `"even"` for
a double-click's even-out and `"key"` for a keyboard step. A host that keeps undo
history can record a step only for `"release"`.

`MosaicView` draws the tree as nested resizable groups (`TileGroup` is one
group). Each render runs `stabilizeTree` against the previous one:

- A subtree equal to one from the last render comes back as the same object,
  so a tree rebuilt from scratch (a preset, a parse) costs nothing.
- A split keeps its React key across edits: a changed split takes the key of
  the split it replaced under the same parent. The root's key is fixed, and a
  leaf's key is its id.
- Every node is memoized on that identity. An edit redraws only the splits on
  its path and mounts only the leaves it adds or moves to a new parent.

`onSizesCommit` gets the index path of the split in the tree on screen at
commit time, so it stays right after leaves move.

**Keep `renderLeaf` stable.** Wrap it in `useCallback` with the dependencies it
really reads. A new function every render redraws every leaf. The CLI workspace's tile
mosaic and its tab grid are conforming callers: what changes per leaf reaches the leaf through
a keyed view store, not through `renderLeaf`.

**Read per tile below a leaf, too.** A memoized leaf still redraws when a hook under
it reads a whole store. A tile's tab bar, caption and chrome read their own tab's
data by id: its session row, its team (`useTabTeamOf`), that team's faces
(`useTeamFaces(team)`), its handle's look and its handle's inbox counts. Each
returns primitives or a shallow-compared row. So another tile's agent, another
team's packs or looks commits nothing in that tile. A switch of the active team
commits nothing in the chrome or tab bar. SourceDiffOverlay may
commit once, through `useScopeActive`, when the tile's own team is left or entered.
The CLI workspace's render seam test checks this. Its `FrameProbe.descendants` hook
wraps each tile frame's whole tree in a `Profiler` and records every commit under
it as `tile:<id>`. A row that changes one tile then asserts that no other tile
committed.

**`keepLeavesMounted` keeps a moved leaf.** A leaf that moves to another split is
otherwise mounted again in its new place. With the prop, each leaf's content mounts once
in an element of its own, and its cell takes that element in, so a preset that reshapes
the whole tree moves every leaf without remounting one. The tab grid uses it, so its
terminals stay attached through a preset change.

## Tile keys

`tile-keys.ts` holds the keyboard's ops over a `TileLayout` (the tree and each
cell's tabs). Each is pure. The tab-bar ops (`pickTab`, `stepTab`, `shiftTab`) return their
input when they change nothing; the others return null when they refuse:

| Op                                              | Does                                                                                                                                                                            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tileNeighbour(tree, from, direction)`          | The nearest tile that way, the one sharing most edge among those; null at an edge (no wrap-around).                                                                             |
| `moveTabToward(layout, cell, key, dir)`         | The tab joins the tile beside, or splits off into its own. Says which tile closed or was renamed.                                                                               |
| `pickTab(cells, cell, n)`                       | Shows tab `n`; 9 or more shows the last.                                                                                                                                        |
| `stepTab(cells, cell, way)`                     | Shows the next or previous tab, wrapping at the ends.                                                                                                                           |
| `shiftTab(cells, cell, key, by)`                | Moves a tab one place in its bar, stopping at the ends.                                                                                                                         |
| `closeTile(layout, cell)`                       | Closes a tile; the tile beside takes its space and focus. Returns a `ClosedEntry`.                                                                                              |
| `closeKey(layout, cell, key)`                   | Closes one tab; a tile's last tab closes the tile. Returns a `ClosedEntry`.                                                                                                     |
| `reopenClosed(layout, entry, focused, noOpens)` | Puts a closed tile or tab back where it was, exactly if its place still fits; with its tile gone, a tab never goes into one of `noOpens` (groups that take no untargeted open). |
| `placeKey(layout, key, focus)`                  | Shows a key a tile holds; else opens it in the focused, last-focused or first tile with room; with no tree, as the one tile.                                                    |

A `ClosedEntry` is `{kind: "tile"}` with the tile's tabs and its `LeafPlace` (parent path, index,
axis and the parent's sizes), or `{kind: "tab"}` with its tile and index. Reopening never opens a
key twice: keys open since stay where they are.

`leafRects(tree)` lays the leaves out in the unit square, which is what
`tileNeighbour` measures.

## Landmarks

`landmarks.ts` holds the window's F6 stops, in `LANDMARK_ORDER`: title bar, nav, workspace
header, tiles, dividers, pinned edge, strip and CLI workspace. A region registers its element while
it shows (`useLandmark(stop, present)` returns the ref to set on it) and draws its own role and name. `focusLandmark(1)`
(F6) moves focus to the next shown stop after the one holding focus, and `focusLandmark(-1)` (⇧F6)
to the one before, wrapping at the ends; a stop nobody registered, or one inert or hidden, is
skipped. Entering a stop focuses where focus last was inside it, else the region itself. Stops may
nest (the CLI workspace holds the tiles while it hosts them): the innermost one holds focus.
With the bottom a workspace slot, the main window passes `BOTTOM_SLOT_LANDMARK_ORDER` as
`focusLandmark`'s second argument: the slot's strip comes before its header and tiles, and the
Agents dock, a stop only there, after them. It has no dividers stop and no `cli` stop (the CLI's
group is the slot's own box, which the tiles stop enters).
With main as the slot, it passes `MAIN_SLOT_LANDMARK_ORDER`: main's strip, header, tiles and
dividers, then the pinned edge, then the area stops, then the Agents dock beside the bottom. A
place that draws a second tile host (the bottom, beside main) registers its own stop,
`area:‹name›`, which holds its dividers too. An order without the area stops' place visits them
after the dividers, or after the tiles in an order with no dividers; the main-slot order names
their place (`AREA_STOPS`, `area:*`), after the pinned edge.

## Drop zones

`EDGE_BANDS` is the one table of drop bands, as fractions of a tile:

| Side   | Box                                                                  |
| ------ | -------------------------------------------------------------------- |
| left   | the outer quarter of the width, full height                          |
| right  | the outer quarter of the width, full height                          |
| top    | the outer quarter of the height, across the middle half of the width |
| bottom | the outer quarter of the height, across the middle half of the width |

The sides win the corners. Each band holds its left and top edges but not its right and
bottom ones. `bandRect(rect, band)` turns a band into a box.

`resolveZoneAt(point, tiles)` picks the band under a point. The first tile
containing the point decides; a point on its centre, or on a side it disables,
is `null` and never falls through to a neighbour.

A drag passes its kind, `resolveZoneAt(point, tiles, { drag })`, and gets a
`DragZoneHit` with the zone's `action`:

| Zone                                    | Tab drag (`"tab"`)   | Tile drag (`"tile"`, by its tab bar) |
| --------------------------------------- | -------------------- | ------------------------------------ |
| an edge band                            | `split` that way     | `split` that way                     |
| the centre, `CENTRE_BAND` (middle half) | `join` (Join as tab) | `swap` (Swap)                        |

Which zones keep the 250 px floor is the drag's to say, as disabled sides
(`dragZoneTiles`, below). `zoneLabel(zone)` is the zone's label: "Split left",
"Split up", "Join as tab", "Swap".

Draw the bands from `EDGE_BANDS` and `CENTRE_BAND`, and resolve the drop with
`resolveZoneAt`, so the highlighted zone and the drop always agree. The
workspace grid does this: each tile registers one frame droppable carrying its
disabled sides, and the drag's collision detection rebuilds the tiles from
those rects.

## Drops

`tile-drops.ts` holds what a drop does over a `TileLayout`. Each op is pure and
returns null when it refuses or moves nothing.

| Op                                               | Does                                                                                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dropAt(layout, source, zone)`                   | A tab on a centre joins that tile, shown; on an edge it splits off into its own tile there. A tile swaps on a centre and re-docks on an edge.                                               |
| `dragZoneTiles(layout, source, rects, options?)` | The tiles for `resolveZoneAt` during a drag: each side `dropAt` refuses is disabled, each side whose drop narrows a tile under the floor, and each side `options.blocked` names for a tile. |

The floor is checked on the layout the drop leaves against the one it starts
from, with the width solver's `narrowsUnderFloor` at the tiles' width
(`options.width`, default the width the rects span): a drop is refused when a
tile ends under the floor narrower than it was, or new. A tile that leaves
first lets its target grow before it splits, and a tile already under the floor
refuses only the drops that narrow it further. A tile renamed when its namesake
tab leaves is measured as the tile it was, not a new one. So a join narrows no
tile, and the floor never refuses one: a tile it closes gives its width to the
one beside, and a tile it renames keeps its width.

A tab can pull off its own tile's edge only while that tile holds another tab,
and never joins its own tile; a tile offers nothing to itself. A one-tab
tile's tab on an edge is its tile: it moves as the tile does, sizes and all,
and is refused where its tile would be. Otherwise a tab takes the same path as
the keys' `moveTabToward`: its tile closes when it was the last tab, and takes
the next tab's name when it was the namesake.

## Agent verbs: dispatcher and gesture table

Every layout save names its cause: `saveLayout` takes a `LayoutCause`, either
`{ gesture }` from `GESTURE_IDS` or `{ system }` from `SYSTEM_SAVES` (in
`gestures.ts`). In dev and tests a save with no registered cause throws; in a
release build it logs a warning and still saves. The cause stays in the
frontend and never crosses IPC.

`tests/fixtures/tile-gestures.json` is the golden gesture table. Each row is a
person gesture and the agent verb that does the same thing. A row names a
`verb`, or is `pending` with an `owner` (the work that ships the verb), or is
`exempt` with a reason and no verb. A row whose gesture hasn't shipped names
its `gestureWork`. `gestureTableProblems` checks the table against
`GESTURE_IDS` in Vitest, and `verb_table_problems` in `groups::verb` checks it
against the Rust tile verbs and the served MCP tools.

An agent's tile and group writes go through one route, `groups::verb::dispatch`.
It checks the tiles flag, parses the args, resolves the window, reduces the
verb over the group's head and writes as the agent, re-reducing when a
person's commit raced in. It answers with one envelope, `status` of `ok`,
`validation` or `refused`; a refusal's text comes from `verb-refusals.json`,
which this folder shares with the Rust side.

To add a verb:

1. Implement `TileVerb` for it and add its `NAME` to `TILE_VERBS`.
2. Flip its rows in the gesture table from `pending`.
3. Register the tool, so it is in the served MCP tools.

The cargo table check fails until all three agree.

A placement verb's args carry the window as a named field, `target: VerbTarget`,
never `#[serde(flatten)]`. Those verbs are `tile_open`, `tile_move` (a tab move
is a `tile_move` with a tab ref) and `group_show`. `open_workspace`, whose
`target` is already a string, takes a top-level `window` instead.
