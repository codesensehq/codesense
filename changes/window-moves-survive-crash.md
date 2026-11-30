---
type: fixed
---

**Moves between windows survive a crash.** A move into another window or back to the main window is saved before the item changes windows. An item handed back to the main window stays in that save until the main window has saved it too, so a crash after the move reopens it once. One case can still lose an item: a move out of the main window when the app dies after the main window lets go of the item and before the move is saved. A move that can't be saved is cancelled and the item stays where it was. If the saved windows file couldn't be read, or had to be restored from its backup, moves are cancelled until you restart the app. If it was saved by a newer version of the app, moves stay cancelled, even after a restart, until you open that newer version again. If there is no data folder, moves still go through but aren't saved.
