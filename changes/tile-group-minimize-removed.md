---
type: removed
---

**Tile groups no longer minimize.** The – button on group and workspace headers, the bar of minimized groups under the tiles, **Minimize group** on the ⋯ menu, and ⇧⌥⌘M and ⌥⌘U are gone. To get a group out of the way, span another group over it with ⌃⌘ and an arrow, and its chip brings it back. A group that was minimized before this update returns to its place when its workspace opens, so nothing is lost. For agents, `tile_minimize` and `tile_restore` now refuse with a message saying minimize is gone, and `tile_list` lists covered groups with `coveredBy`.
