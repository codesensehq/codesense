---
type: fixed
---

**An extra window keeps its context repo after a crash.** Choosing a context repo for an extra window, or the main window passing its repo on to extra windows that had none, was saved only when you quit, so a crash or force-quit reopened those windows without it. So was the repo of a window that a tab move had just opened. Each is now saved as soon as it changes.
