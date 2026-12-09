---
type: added
---

**Agents can nest workspaces.** The new `workspace_move` tool puts a workspace under another one, or back at the top level, and replies with its new parent chain; a move into itself or into one of its own children is refused with the reason. `open_workspace` takes a `parentId` to make a workspace inside a parent in one call, so an agent can build a project of any depth. They replace the `workspace_group_*` tools, which are now removed.
