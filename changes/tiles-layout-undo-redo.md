---
type: added
---

**Undo and redo for the tile layout.** With tiles on, ⌥⌘Z undoes the last layout change in the current workspace or group, and ⌥⇧⌘Z redoes it. Joins, splits, moves, swaps, tab reorders, resizes, Even out sizes and Close tile each count as one step, and an agent's opens into the tiles are steps of their own. After a layout change the status line offers Undo for 10 seconds; ⌥⌘Z keeps working after it has gone. When there is nothing to undo or redo the status line says so. A step never applies over a layout that changed since it was made: the status line says "Nothing to undo: the layout changed since" and nothing moves. ⌘Z stays with the editor and the terminal.
