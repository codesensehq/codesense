---
type: fixed
---

**The pipeline view rescans a large team without re-reading it.** Each scan kept only the indexed stories' parses, so it re-read every doc, HTML file, folder README and inherited file every time. A scan now keeps each file's parse until the file changes, reads only new and edited files, and keeps what it read even when it runs out of time, so the next scan finishes the rest.
