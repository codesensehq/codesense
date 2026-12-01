---
type: changed
---

**Faster first scan after a relaunch.** The pipeline list keeps what it parsed in a private cache file per content folder, so the first scan after reopening CodeSense reads only the files that changed while it was closed. The first scan after an update still reads every file.
