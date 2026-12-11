---
type: added
---

**Every build says exactly which build it is.** Settings › General › About shows the build id under the version (version, commit, features and when it was built, in UTC), and a click copies it with its branch and profile. Agents read the same id as `build` in `get_viewer_state`, `codesense_overview` and `who_am_i`. A build made outside git says `unknown` for what it couldn't read.
