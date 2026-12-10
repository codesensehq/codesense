---
type: fixed
---

An agent outside any tile group (in a pane) now gets a tile opened as a new group beside its workspace instead of a tab no other tile tool could find, and `tile_open` returns as `groupId` the group's `tileId` that `tile_list`, `tile_move` and `tile_close` accept (the saved arrangement is now `fileId`).
