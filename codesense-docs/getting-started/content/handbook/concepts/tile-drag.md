# Dragging tabs and tiles

_With the tiles preview on, you can drag any tab or tile in a team's layout: onto another tile to join it, beside one to split, onto one to swap, or along a tab bar to reorder. A terminal can be dragged out of its workspace into a tile the same way. Nothing you move reloads._

## What you can grab

- **A tab.** Press it and move. A click still just shows the tab: a drag starts only once the pointer moves a few pixels.
- **A tile.** Press the empty part of its tab bar, past its last tab. A tile with one tab moves the same way when you drag that tab.
- **A terminal in a workspace's tile.** Press its caption, the bar above it with its name, and move. Its buttons don't start a drag. A terminal running on another machine stays on that machine: dragged over this Mac's tiles it is offered no zone, and the status line says why, such as "dev runs on Build box, so its tab joins only Build box tiles. Move to New Window opens it in its own window." Dropping it there moves nothing.

While you drag, the page under the pointer doesn't take it, so a dashboard or a file never catches the drag partway.

## Where it can go

The tile under the pointer shows its drop zones: a band along each edge and one in the centre. The zone the pointer is in is solid and labelled, and the others are dimmed. A label next to the pointer names what you are dragging, and the title bar says where it would land, such as "Join as tab: plan.md".

- **A tab on a tile's centre** joins that tile ("Join as tab"). It becomes the tile's shown tab and takes focus.
- **A tab on an edge** pulls it out into a new tile on that side ("Split left", "Split right", "Split up", "Split down"). That works on the tab's own tile too, when it has two or more tabs.
- **A tile on another tile's centre** swaps the two ("Swap").
- **A tile on an edge** moves it to that side.
- **A terminal from a workspace** joins a tile's centre as its shown tab, or splits off on an edge into a tile of its own, beside its own workspace's tile too. Moving a workspace's only terminal minimizes that workspace, which stays the terminal's home.
- **A tile at the window's right edge** pins it to the pinned edge ("Pin ‹name› to the right edge"), when the tile has one tab. The edge lights while the pointer is in it, and the tile leaves the layout as one step you can undo. A tile with more tabs is not offered the edge. If the pinned edge is full, nothing moves and the status line says so.
- **A tab at the window's right edge** isn't pinned: the status line says "Only a tile can be pinned.", and dropping it there moves nothing.
- **A tab along its own tab bar** reorders it. The tabs from the gap slide aside to make room, and a marker shows where it will land. If the bar folds tabs into **+N**, a tab dropped after the last tab shown lands before the folded ones.

A tab or a terminal can join any tile whatever its kind, except a workspace, whose tabs are its own terminals. A zone that would leave a tile narrower than 250 px is not offered.

## Resizing tiles

Each divider between two tiles has a 9 px hit area over its seam. Hover it and it lights, and the pointer becomes the resize pointer; past that band, a click goes to the tile. Drag it and both tiles follow the pointer, while the divider reads the pair's split as percentages, such as "62 / 38". Nothing reloads, and a terminal refits its grid to the new size and keeps its scrollback. Letting go saves the new sizes as one step you can undo. Double-click a divider to even the pair.

While you drag a tab or tile, the dividers take no pointer, so every drop zone stays reachable.

## After a drop

What moved keeps running: a terminal keeps its session and scrollback, a dashboard isn't loaded again, and anything you typed stays.

The status line says where it went, such as "Moved notes.md to plan.md, right", with **Undo** for 10 seconds. Undo puts the layout back as it was before that one drop. <kbd>⌥⌘Z</kbd> does the same, after the line has gone too, and <kbd>⌥⇧⌘Z</kbd> redoes it (see [Keys](tile-kinds.md#keys)). If the layout has changed since, Undo says "Nothing to undo: the layout changed since" and changes nothing.

Undo for a terminal dragged out of a workspace puts it in that workspace's Hidden tabs, still running, not back in its place among the workspace's tabs. If moving it minimized the workspace, because it was the only tab, the workspace opens again with the terminal in its Hidden tabs.

## Cancelling a drag

A drag cancels without moving or saving anything when:

- you press Esc
- the window loses focus or is hidden
- the pointer is lost, for example when the system takes it
- a tile closes or the layout changes under the drag, for example when an agent writes the team's layout
- the terminal you are dragging ends, exits or is hidden
- you switch teams

Nothing is saved until you drop.

With the tiles preview off, tabs and workspaces drag as they did before, the right edge pins nothing, and dividers are the thin handles they were.
