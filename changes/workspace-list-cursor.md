---
type: fixed
---

**An agent paging through your workspaces can't loop.** When the workspace a page ended on is deleted, `workspace_list` now says so instead of starting again at the first page, and its `parent` filter matches a workspace name in any case.
