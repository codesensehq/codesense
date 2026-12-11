---
type: fixed
---

**Agents can read big app and HTML tiles again.** `tile_read` on an app tile now returns a short summary of each published view (its query, row count, selection and state) instead of every cached row, and read answers are left out, so a mail tile no longer returns hundreds of KB. Agents ask for rows when they need them: `view` with `offset` and `limit` for a window, or `views: true` for everything. A tile's element snapshot now stops at a 2-second budget and returns what it has, marked truncated, instead of nothing, and a tile that doesn't answer at all now says why.
