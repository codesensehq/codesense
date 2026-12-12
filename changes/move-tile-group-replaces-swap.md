---
type: changed
---

**⌃⌥⌘ with an arrow moves the focused tile group through the layout, and Swap is gone.** Up and down trade places in its column. Left and right move it into the next column, above or below the group there depending on where it sits. At the window's edge it splits off into a new column, and moving it back rejoins it. A tile group's ⋯ menu has **Move group** with the same four moves in place of **Swap with**, and a whole group dragged onto another group's middle joins it as tabs. Agents can make the same move with `tile_move`'s `to.direction`, and `tile_list` now gives each open group's place as a `rect`.
