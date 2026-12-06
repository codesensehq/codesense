---
type: added
---

**Agents can rearrange tiles.** `tile_move` moves a tab or a whole tile group into another group or splits it out to a side of one ("left of the agent group"), and reorders tabs; `tile_close` closes a tab or a group with the usual close checks; `tile_list` now shows each group's tabs; `tile_open` takes `target:{group, side}` to open a file in a named group; and `tile_list`, `tile_minimize` and `tile_restore` take a `workspace`. Each is one undo step and never moves your focus.
