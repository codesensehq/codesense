---
type: removed
---

**The `workspace_group_*` MCP tools are gone.** Nested workspaces replaced workspace groups: use `workspace_move` to put a workspace under a parent or back at the top level, `open_workspace` with a `parentId` to make one inside a parent, and `workspace_list` to read the tree. Calling one of the old group tools now returns the standard unknown-tool error.
