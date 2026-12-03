# Windows

_Move a tab, a workspace or a group into a window of its own, and bring it back. Agents and terminals keep running throughout._

CodeSense opens in one main window. With tiles on, you can move a tab into a new window, or open a workspace or group in one, and put that window on another monitor. Each thing lives in one window at a time. Moving it never restarts it: a terminal's session keeps running in the terminal server, and only the window that shows it changes.

> **With tiles off**
>
> Separate windows come with tiles, which ship turned off. With tiles off, CodeSense has one main window, and nothing moves into a window of its own.

## Move a tile to another window

Open a tile's **⋯** menu and choose **Move to ▸**. Below the tile rows are one row per other window on the same context repo, such as "Window 2: Docs". Choose one and the whole tile, with its tabs, leaves this window and appears in that one. Nothing is copied, and the tile's agent, terminal or file keeps running. A window that shows nothing, a window on another repo and a window still opening are not listed; a minimized window is. A window keeps its number while it is open, even after a lower-numbered window closes.

If the tile was the last one in a window, that window stays open and shows its empty placeholder. If the other window already held the tile, it comes forward and the tile is removed from this one. If the tile changed while you moved it, you see "‹name› changed while you moved it" and nothing moves. A move doesn't join Undo Layout, because it changes two windows. This is **Move to ▸ Window only**: a workspace or group moves with **Open in New Window**.

## Move a tab to its own window

Choose **Move to New Window** from a tab's menu, or from the palette (<kbd>⌘K</kbd>). It works for a file, a dashboard, a story page or an Inbox message. The new window comes forward and takes focus, and that is the only sign the move worked: there is no message.

The new window shows the tab full-window under a small caption bar with its name and team. The bar's **⋯** menu has **Move into Main Window** and **Close**, and the palette there offers **Move into Main Window** too. The window's title is the tab's name and its team, such as "invoice-flow.md · billing".

A moved tab is read-only: to edit it, move it back. Anything it opens, such as a link in a file or a file a dashboard opens, opens in the main window, which comes forward. A dashboard there has no **Edit source**. **Move into Main Window** puts the tab back in its team in the main window. **Close** closes the tab: it doesn't go back to the main window.

Some tabs can't move, and their row stays in the menu, dimmed, with the reason:

- An agent or terminal tab moves with its workspace: open the workspace in a new window instead.
- A tab with an unsaved edit says "Couldn't move ‹name›: it has an unsaved edit; finish or discard it first".
- A tab that can't be reopened elsewhere, such as Settings or a file from a worktree, says "This tab can't be reopened in another window".

## Open a workspace or group in a new window

Choose **Open in New Window** from the Workspace or Group button's menu, or "Open ‹name› in New Window" from the main window's palette. Its tiles move to the new window as they are, live, and its agents keep running. The window it left goes back to what it showed before.

From a group, the group opens. From a workspace, the team's Home opens, the view the workspace's tiles are in. While the new window waits, it shows the group's name. If a tile has an unsaved edit, or a terminal can't move, nothing opens and the menu says why (see [When a move is refused](#when-a-move-is-refused)).

A dashboard in a second window opens files in that window, and its menu has **Edit source**. A dashboard in a moved tab's window still opens them in the main window.

A second window is a full window, not tied to a team. It has its own strip, with Home and its one workspace or group, its own pins, a collapsed nav and the Inbox count in its title bar. Its title is the workspace or group, then the context repo. The CLI workspace at the bottom stays in the main window only.

- A second window shows its own workspace or group, on its own context repo. Switching repo in the main window doesn't move it.
- A workspace or group of a repo shows in one window at a time. Opening one that another window shows takes you to that window. A window whose workspace or group is gone shows its repo's Home, or, when Home is open elsewhere, says "Home is showing in window ‹n›" with **Go to window**.

## Something another window holds

When another window holds a workspace or tile, the main window's nav marks its row "in window 2". Clicking the row brings window 2 forward instead of opening a second copy.

A tile is live in one window at a time. Where it's live elsewhere, it shows "Showing in window ‹n›" with two buttons:

- **Bring here** moves the tile to this window.
- **Go to window** brings the window that has it forward.

When **Bring here** can't move it, the tile keeps **Go to window** and says why.

## Find a window

On a Mac, the **Window** menu, the last one in the menu bar, lists every open window. Choose one to bring it forward. **Minimize**, **Zoom** and **Bring All to Front** are there too, and <kbd>⌘\`</kbd> cycles through the windows. macOS keeps <kbd>⌘\`</kbd> and <kbd>⌘⇧\`</kbd> for that, so neither can be set as a shortcut.

On every platform, the main window's command palette (<kbd>⌘⇧P</kbd>) lists the other windows while one is open:

- **Go to Window ▸ ‹title›** brings that window forward, even when it's minimized. Two windows with the same title each add their window number, such as "Release prep · 2" and "Release prep · 5", and the list runs in window-number order. A window with no title reads "Window".
- **Next Window** brings forward the window after the one you're in, then wraps round to the main window. It has no shortcut until you set one in Settings → Shortcuts.

Bringing a window forward changes nothing in it: what it shows stays as it was.

## Keys in a window of its own

Your keys work in whichever window you're in. In a window that shows a moved tab, a few keys act on that window:

- <kbd>⌘W</kbd> closes the tab, as **Close** does: it doesn't go back to the main window. In a window with nothing left in it, <kbd>⌘W</kbd> closes the window.
- <kbd>F6</kbd> and <kbd>⇧F6</kbd> move focus between that window's regions.
- **Move to New Window**, **Move into Main Window**, **Close**, **Show Main Window** and **Next Window** act on the window you're in, from the menu bar or a shortcut you set.

Every other key brings the main window forward and runs there, once, as if you had pressed it in the main window. The command palette (<kbd>⌘⇧P</kbd>), a new terminal tab (<kbd>⌘T</kbd>) and the workspace keys, such as closing a workspace, all work this way. A key pressed while a dashboard has focus works the same. A dashboard's own commands run only in the main window, so their shortcuts do nothing in a window of its own.

In a window that shows a workspace or group, its keys act on that window: its terminals, its strip, its group slots and <kbd>⌘W</kbd>, which closes the focused tile's tab, then the window once no tile is left. **Settings**, **Machines** and **Source repos** open in the main window. A key that has no meaning in that window does nothing; it never lands on a workspace in the main window.

## When a move is refused

A move that can't happen leaves everything where it was and says why, in the menu row or in a message:

- "‹name› has an unsaved edit; finish or discard it first"
- "‹name› is already moving"
- "Couldn't move ‹name›: the other window didn't answer"
- "Couldn't move ‹name›: the new window didn't open"
- "Couldn't move ‹name›: the other window closed"
- "That window already has an item open"
- "‹name› can't be opened in a new window: ‹reason›", or "‹name› couldn't open in a new window" when it timed out

A tab you start editing while it moves stays where it was and says "Finish or discard your edit first (Done · Esc)".

Terminals move only when they run on this Mac:

- "Terminals on other Machines can't move to another window yet. ‹Machine› has terminals here." A workspace or group with a terminal on a [remote machine](remote-machines.md) stays in its window.
- "Update the terminal server to move terminals between windows" means this Mac's terminal server is from an older CodeSense. Update it, then move again.

While a move is on its way, the new window says "Moving ‹name›… It opens here when window ‹n› lets go." If the move doesn't finish within a few seconds, it gives up and the window it came from says so.

A window whose last item moved out or was closed stays open and says "Nothing in this window", with **Go to main window** and **Close window**.

## When a window closes or crashes

Close a second window and what it held goes back to the main window. The same happens if the window crashes. No terminal or agent session ends: they run in the terminal server, not in a window, and they show again in the main window. See [Terminals](terminals.md#closing-the-window-vs-quitting) for what keeps running when you quit.

Terminal output goes to the window that shows the terminal. A terminal that needs you still raises its dot and the badge in the main window, wherever it's showing.

A window with an unsaved edit stays open when you close it: finish the edit (Done) or discard it, then close again.

Detaching a context repo moves its windows' tiles back to the main window, except a window with an unsaved edit, which stays until you close it.

## When a display comes and goes

Unplug a display and each window on it moves to a display that's still there, inside the screen, at the same size where it fits. A maximized window stays maximized. Plug the display in again and each window goes back to where it was on it. The same happens when a display changes resolution or wakes late from sleep.

- A window that moved because its display is gone tells you once: "‹title› moved here because its display is gone. It goes back when you plug it in."
- A window you move or resize while its display is away stays where you put it. It doesn't go back when the display returns.
- A minimized window moves when you open it again. A full-screen window stays where it is.

## When you quit and open CodeSense again

Windows come back where you left them: each window that was open when you quit opens again on the same monitor, at the same place and size, with what it held. A maximized window comes back maximized. The main window comes back where you left it too.

- A window whose monitor is gone, such as one on a display you've unplugged, comes back on the main display, inside the screen. Plug the display in again and the window goes back to it.
- A window you closed stays closed: what it held is in the main window.
- Switching profile puts what the other windows held back in the main window, then opens the windows the new profile had open when you last quit with it.
- A window that can't open again puts what it held back in the main window.

With tiles off, only the main window comes back where you left it. What the other windows held opens in the main window.
