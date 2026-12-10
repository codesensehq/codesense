---
type: added
---

**Each open app tile keeps its own settings.** An app declares per tile what can be set, like a filter, the senders it focuses on or a sort, with optional defaults. Each open instance keeps its own values on this Mac, so changing what one inbox shows leaves the others as they were. The tile reads and changes them with `codesense.app.settings()` and `setSettings()` and hears every change through `onSettings`. Agents use `tile_settings`, and `tile_read` and `app_describe` include them. Settings are never stored in a context repository, and a setting an older version of the app saved is kept and ignored.
