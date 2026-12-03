---
type: fixed
---

**The main window reads every team's files.** With one team active, opening or listing another team's file in the same context repo no longer shows it as missing: the app's own windows (the main window and its pane windows) now read each file with the scope of the team that owns it, as their saves already did. Frames and agents keep their own scope. The main window also reads another org's files on the same profile, and follows a link from one of the profile's orgs into another. A file reached through any other link that leads out of its context repo or worktree, or into another profile's files, is now refused. Epic, branch-review and team workspaces still list and open their files.
