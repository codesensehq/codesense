---
type: fixed
---

**An agent's tile opens are marked in every window.** When an agent opened a tile in a second window, that window didn't mark the new tab or post the status line, because the agent-open listener ran only in the main window. Every window now runs it. The status line's Undo hint and the expanded-tile chip now show their shortcuts in your platform's style: ⌥⌘Z and ⇧⌘M on macOS, Ctrl+Alt+Z and Ctrl+Shift+M elsewhere.
