---
type: changed
---

**Saved workspaces scale to hundreds.** Each saved workspace now has its own file in the app data folder (`named-workspaces/`), so saving one writes only that file. The old single `named-workspaces.json` is split once on first start and kept as `named-workspaces.json.bak`. `workspace_list` takes optional filters: `open`, `parent` (a workspace's direct children, or `""` for the top level), `query` (a name match) and pages with `limit` and `cursor`; with none it lists every workspace as before.
