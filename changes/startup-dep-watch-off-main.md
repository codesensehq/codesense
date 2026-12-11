---
type: fixed
---

**CodeSense no longer holds its window back while it sets up a file watcher.** On a busy disk, starting the watcher for `~/.codesense` could stall startup for many seconds before the app appeared. It now starts in the background, and the log names any slow startup step.
