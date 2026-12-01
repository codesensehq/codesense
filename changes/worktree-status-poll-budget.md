---
type: fixed
---

**Many worktrees no longer keep git busy while you're idle.** The Worktrees listing re-reads a worktree's status only when its branch or index changes, you open it, or a session there ends (a worktree with a live session still refreshes every minute), and at most 4 git reads run at once across the whole app, so a listing behind a hung repo returns in about 3 seconds.
