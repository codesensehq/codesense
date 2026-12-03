---
type: fixed
---

**`set_viewer_state` no longer reports a tab change it didn't make.** An `activeTab` naming a file with no open tab in its team (in the patch's `openTabs` or the viewer's) is refused with `status: invalid` and a message naming `activeTab`; nothing in the patch is applied. With tiles on, files open as tiles, so an `activeTab` or `openTabs` write is refused with a pointer to `tile_open`. A valid `activeTab` now switches the tab as a click does, and `openTabs` replaces only the teams it names, so another team's tabs are kept.
