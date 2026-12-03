---
type: fixed
---

**The main window reads every team's files.** With one team active, opening or listing another team's file in the same context repo no longer shows it as missing: the app's own windows (the main window and its pane windows) now read each file with the scope of the team that owns it, as their saves already did. Frames and agents keep their own scope. A file reached through a link that leads out of its context repo or worktree, or into another profile's files, is now refused.
