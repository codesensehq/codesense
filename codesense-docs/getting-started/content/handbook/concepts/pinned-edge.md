# The pinned edge

_With the tiles preview on, the main window keeps up to three tiles on a thin strip at its right edge, one click away whatever the layout shows. The strip takes the right pane's place: the main window has no right pane while the preview is on. A window starts with the Inbox and Notes pinned. This is a preview: what works today is below._

## Pins

Each pin is a 32 px strip with its kind's icon and its name running down the strip. The Inbox pin carries a badge with how many Inbox items wait on you. A screen reader reads a pin by name, count and state, such as "Inbox, 2 wait on you, pinned", with ", open" while its overlay shows.

You can also pin a tile by dragging it to the window's right edge (see [Dragging tabs and tiles](tile-drag.md)).

Pins belong to the window, not to a team, workspace or group: switching any of them keeps the same pins. A window holds three at most.

## Opening a pin

Click a pin to open its overlay: the pin's tile shows over the right of the tiles, and no tile moves or resizes. It is the same tile every time: an Inbox you scrolled, or Notes you were typing in, is just as you left it, and nothing reloads. Click another pin to switch to it.

<kbd>Esc</kbd> closes the overlay and puts focus back where it was before it opened. A click anywhere outside it closes it too, and focus stays where you clicked.

A pin whose tile is also in the layout doesn't open an overlay: clicking it focuses that tile.

## Pinning a fourth tile

When three tiles are pinned, pinning another asks which to unpin. The "Pinned holds 3" menu lists each pin as "Unpin ‹name›". Use the arrow keys, <kbd>Home</kbd> and <kbd>End</kbd> to move through it, and <kbd>Enter</kbd> or <kbd>Space</kbd> to choose. Cancel, or <kbd>Esc</kbd>, keeps the three you have.

## The Inbox count

Switching teams, workspaces or groups never hides the Inbox count. While the Inbox is pinned, its pin carries the count, and while it is in the layout you see the Inbox itself. When it is neither pinned nor in the layout, the title bar shows "Inbox, ‹n› wait on you" while anything waits; click it to open the Inbox in the tiles. The count is the same everywhere: the unread Inbox items waiting on you across the window's teams. Updates are not counted.

## Keys

- <kbd>⌘J</kbd> opens the overlay of the pin you used last, or the first pin before you have used one, and closes the overlay that is open. A pin that is also in the layout focuses its tile instead. The menu and the shortcuts list name it "Last-Used Pin's Overlay".
- <kbd>⇧⌘I</kbd> opens the Inbox wherever it is: it focuses its tile when it is in the layout, opens its overlay when it is pinned, and otherwise opens it in the tiles.
- <kbd>F6</kbd> and <kbd>⇧F6</kbd> visit the pinned edge as one of the window's regions, after the tiles. For a screen reader it is a region named "Pinned".

A shortcut you rebound yourself keeps its keys.

## Other windows

Any window other than the main window has no pinned edge and no title-bar Inbox count.

With the tiles preview off there is no pinned edge or title-bar count, <kbd>⌘J</kbd> toggles the right pane and <kbd>⇧⌘I</kbd> opens the right pane's Inbox, as before.
