---
type: added
---

**An agent can move a session into a tile tab.** `tile_move` takes `sessionId`: a live session that sits in a workspace's terminal strip (an agent's own, to move itself) moves into the tiles on screen as a tab, into a named group or beside it, else the tile a new tab opens in. It is the same session, never restarted: its scrollback, inbox and identity stay, and the strip no longer shows it. One undo step for the person, and keyboard focus stays where it is.
