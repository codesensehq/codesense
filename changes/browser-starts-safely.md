---
type: fixed
---

**The Browser no longer crashes CodeSense as a tab opens.** The browser engine now starts at a safe moment between the app's events, never in the middle of one, and the tab shows "Starting the browser…" until it's ready. If a dialog is open, the tab waits and retries. The engine's log from the previous run is now kept beside the current one (`engine.previous.log`), so a crash leaves its log behind.
