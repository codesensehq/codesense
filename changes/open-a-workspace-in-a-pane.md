---
type: added
---

**An agent can open a workspace in the right or bottom pane.** `pane_open` takes `workspaceId` (a workspace's id or name) and `pane` (`right`, the default, or `bottom`): that workspace shows in the pane with its own tiles, and the pane opens if it was closed. A pane holds one workspace, so another one there goes back to the foreground, and one shown in the other pane moves here with its tiles. `pane_close {pane}` empties a pane and hides it. Neither moves keyboard focus, and what each pane shows comes back after a restart.
