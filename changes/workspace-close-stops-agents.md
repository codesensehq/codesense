---
type: changed
---

**Closing a workspace from the Workspaces list stops its work.** Switching between workspaces never stops anything; closing one is now the deliberate stop. Its agents and terminals end and its row moves to Closed, keeping its layout, worktree, files and place in the tree. Close it with the row's ×, its ⋯ menu ("Close workspace…"), or Delete or ⇧⌘W on the focused row. When an agent is working, a dialog names it first; closing a parent closes the open workspaces under it too, deepest first, after one dialog that lists every agent that will stop. A workspace whose agents are all idle closes at once.
