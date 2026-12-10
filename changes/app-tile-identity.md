---
type: fixed
---

**An app's tile is one tile, named by its app.**
- **Tab name:** the tab reads the app's name and the tile's, such as "Gmail Inbox". It never shows the page's file name, `.html` or folder path. Apps name themselves with `title:` in `app.yaml`, and each tile can add its own `title:`.
- **One identity:** opening the page by its file, from an agent's `tile_open` or from a saved layout gives the one app tile. If it's already open, that tile is shown, never a second copy.
- **Agents can drive it:** an app tile opened by its file can be listed by `tile_read` and controlled with `tile_act`, even when it comes from your Private content.
- **Reload:** the tile's ⋯ menu has Reload, and ⌘R reloads the focused app tile. Both load the page again from its package, and the tile keeps its settings.
