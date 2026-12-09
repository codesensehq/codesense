---
type: added
---

**A Gmail sync example keeps your inbox in your Private records, so an inbox page updates within seconds.** While the tile is open, it checks the newest inbox message ids every 15 seconds. It fetches headers only for new ids and writes only the rows that changed to the `mcp-gmail-inbox` collection: sender, subject, date, unread, labels and thread id, never a body or a snippet. A `sync-status` record says whether the sync is ok or needs a login, an approval or setup. Pages read the collection with `codesense.subscribe('records', …)`, from Private content or, under the default Open policy, from team content.
