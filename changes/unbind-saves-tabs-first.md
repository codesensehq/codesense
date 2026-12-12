---
type: fixed
---

**Closing a pane's workspace can't lose its tiles in a crash.** When a workspace leaves the right or bottom pane, its tiles become tabs in the main area. Those tabs are now saved before its own layout is cleared, so a crash or force quit in between no longer loses them.
