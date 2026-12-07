---
type: added
---

**Agents can nest workspaces.** The new `workspace_move` tool puts a workspace under another one, or back at the top level, and replies with its new parent chain; a move into itself or into one of its own children is refused with the reason. `open_workspace` takes a `parentId` to make a workspace inside a parent in one call, so an agent can build a project of any depth. The `workspace_group_*` tools still work for one more release, as aliases over the same tree: a group is any workspace that has children, and they no longer write the old groups. Each reply says it is deprecated.
