---
type: security
---

**A tile only runs view actions it registered.** The page runtime now calls a tile's view-action handler only for a string name the tile registered with `app.onAction`; any other name in a posted message is refused.
