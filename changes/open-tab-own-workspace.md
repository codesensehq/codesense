---
type: fixed
---

**Agents can open a terminal tab in their own workspace.** `open_terminal_tab` no longer answers "no open workspace" for the workspace an agent is running in. It takes a story workspace's bare story id, `story:<id>` or its full layout key, and your own workspace (the `workspace` `who_am_i` returns) counts as open even when the viewer isn't showing it.
