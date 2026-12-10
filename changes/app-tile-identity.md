---
type: fixed
---

**An app's tile is one tile, named by its app.** Its tab reads the app's and the tile's names from `title:` in `app.yaml` (such as "Gmail Inbox"), never the page's file, `.html` or folder. Opening the page by its file, by an agent's `tile_open` or from a saved layout gives that one tile, and shows it when it's already open. Agents can read and drive it with `tile_read` and `tile_act`, even from your Private content. The tile's ⋯ menu has Reload, and ⌘R reloads the focused app tile from its package, keeping its settings.
