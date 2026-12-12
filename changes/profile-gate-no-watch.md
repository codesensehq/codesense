---
type: fixed
---

**Opening CodeSense no longer stalls on the saved-settings read while a file watch is set up.** Reading your saved settings at startup could wait many seconds behind a file watch being attached. The watch is now set up after the read, so loading your layout doesn't wait on it.
