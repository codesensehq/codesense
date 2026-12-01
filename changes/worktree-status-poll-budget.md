---
type: fixed
---

**Many worktrees no longer keep git busy while you're idle.** The Worktrees listing re-reads a worktree's status only when its branch or index changes, you open it, or a session there ends (a worktree with a live session still refreshes every minute), and at most 4 git reads run at once across the whole app. Repos whose git hangs cost a listing about one 3-second timeout between them, and later listings read them after the rest, so they no longer hold up the other rows.
