# Files in tiles

_With the tiles preview on, a Markdown or HTML file opens as a tab in a tile, so you can read a story, a doc and a page side by side and edit one of them without losing what you typed. With the preview off, files open in the viewer as before._

## The file tab

A file's tab shows its icon, its name and its folder in a muted colour. The active file's controls sit at the right of the tile's bar:

- **Edit**, on a Markdown file only. An HTML file has no Edit.
- **⋯**, with Related ▸ (the file's supporting docs, Relate a file…, your notes about it and New note about this), Metadata, Copy path and Export to PDF. A private file that replaces a team file shows a **Private override** chip on its tab, and ⋯ offers **Show team version** and **Show private version** to switch between the two.
- **✕** closes the tab. A closed file can be reopened with <kbd>⇧⌘T</kbd>. Closing a tab never deletes the file.

## Editing without losing an edit

**Edit** turns the tile into the editor, in the same place. While it edits, the tab shows **Unsaved** once you have changed something, and **Done**. If you press Done or Esc with unsaved text, the editor asks before it discards anything.

While a file has unsaved edits, a small dot takes the place of its ✕, named "Unsaved, close". Clicking the dot, or pressing <kbd>⌘W</kbd>, asks before it closes, as a tab with unsaved edits always has.

Your edit stays when you focus another tile, split, move the tab to another tile, or close the tiles beside it. A tile with unsaved edits is never unloaded to save memory, however many tiles are hidden. Each tile keeps its own scroll position.

## Focus and find

A click anywhere in a file tile focuses it, inside an HTML page too. The focused tile draws an accent edge, and these keys act on its file:

- <kbd>⌘F</kbd> opens find under the tile's tab bar. It searches that file only, and its count names it, such as "2 of 5 in team-handbook.md". <kbd>Enter</kbd> and <kbd>⇧Enter</kbd> step through the matches, and Esc closes find. While a file is being edited, <kbd>⌘F</kbd> is the editor's own find. Find doesn't search inside an HTML page's own text yet.
- <kbd>⌘E</kbd> edits a Markdown file.
- The arrow keys, Page Up and Page Down, Home and End scroll the focused tile, and <kbd>⌘A</kbd> selects its text, never another tile's.

## Preview tabs

A file you single-click in the nav opens as a preview tab, its name in italics. The next file you single-click replaces it, in the focused tile only, so browsing doesn't fill your tiles. A preview becomes a tab you keep when you edit it, move it to another tile or split it, double-click the file, or open it with <kbd>⌘P</kbd>. A tile holds at most one preview.

## Open to the side

**Open to the side** in the nav's file menu, or <kbd>⌥⌘\</kbd> with a file selected in the nav, opens the file in a new tile beside the one you're in. It is one step for layout undo.

## A file that is already open

Opening a file that is already open in this window, by any of these ways, shows and focuses its tab where it is. A second copy never opens.

See also [Tile kinds](tile-kinds.md) and [Dragging tabs and tiles](tile-drag.md).
