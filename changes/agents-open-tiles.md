---
type: added
---

**Agents can read your tiles and open a view beside themselves.** With tiles on, `group_list` and `group_get` read the saved arrangements, `get_viewer_state` carries the focused window's as `group`, and `tile_open` opens a file, dashboard, story page or Inbox beside the calling agent's tile without taking your focus: the new tab pulses once, reads "added by ‹agent›", and the status line offers Show and Undo. A view from another context repo asks you to pin it first. `pane_open` becomes an alias of `tile_open` with tiles on, and it and `reorder_workspace` now go through the Interactive gate.
