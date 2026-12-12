---
type: changed
---

**`workspace_close` stops a named workspace's agents, as the Workspaces list's Close does.** Closing a named workspace over MCP ends its agents and terminals and keeps it listed, closed, with its layout and nesting. If an agent in it is working, the call returns `confirmationNeeded` with the working agents' names; call again with `{confirm: true}` once the person agrees. Idle agents and shells end without asking.
