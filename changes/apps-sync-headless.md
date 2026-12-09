---
type: added
---

**Apps sync on their own.** An app package in `apps/<id>/` now syncs every few minutes with no tile open, once its `<id>-sync` collection has a `settings` record with `enabled: true`. Its sync reaches only its own MCP server and only the read tools its `app.yaml` lists that the server marks read-only or lists in `read_tools`. After each run a `status` record says `ok`, `needs-login`, `needs-approval`, `needs-setup` or `error`, without any token, URL or server content, and a failing app waits longer each time, up to 30 minutes. Two new agent tools, `app_list` and `app_validate`, show each app's state and list the problems in its manifest.
