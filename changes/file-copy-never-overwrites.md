---
type: fixed
---

**Duplicating or renaming a file never overwrites one that appeared meanwhile.** A copy now takes its free name and is written in one step, and a rename refuses a name that's taken by the time it runs. Both read and write the file off the app's main work loop, so a large file no longer stalls other work while it copies.
