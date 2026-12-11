---
type: changed
---

**Every launch opens as a tile tab.** With tiles on, an agent or terminal launched by a seat (`open_workspace … agent:`), the Agents app's Launch, the workspace's New terminal chooser, `open_terminal_tab` (with an argv or `headed:false` too) or a visible routine now goes on as a tab of a tile in its workspace, never only in the workspace's terminal strip. A hidden or background launch (a handoff, a worker an agent spawns, an unfocused routine) is added behind: its tile keeps the tab it had in front, and keyboard focus stays where it is.
