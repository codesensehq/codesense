---
type: fixed
---

**+ → Terminal opens a terminal in every tile group, terminals show their names, and an ended shell shows Ended.** + → Terminal in a team's group now starts its shell in the first open workspace when the team's active workspace is not open, and says why on the status line when none is, instead of doing nothing. A workspace's own group gets a Terminal row too. A terminal opened with a name shows that name on its tab, and a shell whose session is gone shows "Terminal", never its raw `shell-…` id. A shell tab whose session is gone shows an Ended bar with Restart (a new shell in the same tile) and Close, not a blank body.
