# Tile kinds and tabs

_With the tiles preview on, a tile in a team's layout can hold dashboards, files, story pages, diffs, Notes and the Inbox, each in a tab bar of its own. This is a preview: what works today is below, and the rest is still to come._

## Every tile has a tab bar

Each content tile shows one tab bar, whether it holds one tab or five. Each tab has its kind's icon and its name. An HTML file from another team also shows that team's chip, and stays whole when the name is cut off. A cut-off name keeps its full text in the tab's tooltip and in what a screen reader reads. The active tab's own controls sit at the right of the bar, then ⋯ and ✕.

Each tab is paired with its content for a screen reader. A right-click on a tab, or the menu key on a focused tab, opens that tab's menu without switching to it. The menu closes if its tab closes.

Closing or reordering a tab redraws only the bar, so the content in the other tabs keeps running. To move a tab or a tile, drag it (see [Dragging tabs and tiles](tile-drag.md)) or use its menu, below.

## Open a new tab in a tile

**+ New tab**, after a tile's last tab, opens a menu of what can join that tile: Agent…, Terminal, File… (a Markdown or HTML file), Note and Inbox. A row shows its key where it already has one. What you pick opens as the tile's front tab, with focus in it: Agent… lists the agents to launch, Terminal starts a new shell, and File… opens Quick Open. Enter or Space on + New tab opens the menu, and Esc closes it and returns focus to +. <kbd>⌥⇧⌘N</kbd> opens the same menu on the focused tile.

With the tiles preview off, a workspace's + still opens a new shell, and ⌥-click or right-click on it still opens the New terminal chooser.

## Move, split and rename from a menu

A tab's menu (right-click it) has **Split Right** and **Split Down**, which move the tab into a new tile beside its own, and **Move to**, which lists every other tile by name and a new tile on each side. A tile row shows its <kbd>⌥⇧⌘</kbd>-arrow key when that key goes there. The tab keeps its session: a terminal moved this way keeps running. A tile's ⋯ is always the tile's menu: its shown tab's own items, then Move to for the whole tile. Split Right, Split Down and a tab's own Move to are on the tab's right-click menu. The command palette has them too, for the shown tab of the focused tile, or of the tile focused last: **Split Tab Right** and **Split Tab Down** move it, and **Move Tab to…** opens its menu under it. They are listed only while there is such a tile. Each move shows in the status line, such as "Moved notes.md to board.html, right", and is one step for layout undo. A move that would change nothing is greyed out.

A shell's or an agent's tab can be renamed in place: double-click its name, press <kbd>F2</kbd> on it, or pick **Rename…** on its menu. Return keeps the new name and Esc the old one. Only the tab's label changes; an agent keeps its own name in the tooltip and the lists.

## What each kind shows

- **Dashboard.** The page, with no caption of its own.
- **File.** Its name on the tab, with its path in the tooltip. An HTML file opens in its frame and shows where it comes from, and its unread count when it reports one. A Markdown file opens in the Markdown viewer. Editing, find and preview tabs are in [Files in tiles](file-tiles.md).
- **Story page.** The owning team's story page, named by its story id.
- **Diff.** One of the story's worktrees against its base. The worktree picker and ‹ › (previous and next change) are in the bar. ⋯ holds Open in Finder and Copy path for the picked worktree. For a worktree on another machine, Copy path says "On ‹machine›" and copies that machine's path.
- **Notes** and **Inbox.** The same Notes and Inbox as the right pane. An Inbox tile shows its own org's Inbox.

- **Terminal.** A shell or agent terminal moved out of its workspace, below.

## When a tile's file is gone

If a file moves or is deleted without CodeSense seeing it, for example in a sync, its tile keeps its place and reads "Not found" with the file's team and path. It is never closed for you. When the team holds exactly one file of the same name, the tile names it as a likely match.

- **Open match** opens that file in the tile's place.
- **Find** puts you in the file list's search.
- **Remove** closes the tile, with Undo on the status line.

## A terminal in a tile

A terminal that moves into a tile is the same terminal: the same session, the same scrollback, and the same process. It shows in that tile only: it leaves its workspace's tabs and its Hidden tabs, so it is never on screen twice. Opening it again shows the tile that has it. Closing its workspace, or minimizing it, leaves it running. Moving a workspace's only tab into a tile minimizes that workspace. One team's tile does not show another team's terminal.

A terminal that no tile shows any more goes back to its workspace's Hidden tabs, where you can see it and end it. That happens after a crash, or when a layout change drops its tile. If its workspace is minimized, the workspace reopens first. With the tiles preview off, a terminal from a tile shows in its workspace's Hidden tabs.

A terminal tile can move to another window too, and it is still the same terminal there. The main window counts it as shown, so it never comes back to a Hidden tab while that window has it. Closing a shell's tile in that window ends the shell. Closing an agent's tile, or closing that window, sends the terminal back to its workspace's Hidden tabs, once. A terminal moves into a tile only in the main window, since the other windows have no workspace tabs to move it from.

To move a terminal into a tile, drag it by its caption in its workspace's tile: see [Dragging tabs and tiles](tile-drag.md).

## An agent in a tile

An agent's tile shows its chat over its terminal. While a turn is running, **■** takes Send's place in the composer: it interrupts the turn, as Esc in the composer and **Interrupt** at the top of the tile's ⋯ do. Interrupt stops the turn and leaves the agent running; Stop… ends it, and asks first. A headless agent, an agent on another machine, or one whose CLI has no interrupt key shows none of them.

When the agent waits on you, the line above its composer reads "Waiting for you" with its question, or with what it waits on, such as a permission or a PR to merge. Send is back in the composer, and its tab carries a **?** mark. Once you answer, the line goes and the tab's mark with it. A waiting agent's tile stays loaded while it is out of sight, so it is ready when you come back.

In a narrow tile the agent keeps its Chat | CLI switch in its one tab bar. In a short tile its chat shows its last three messages above the composer. A tab bar too narrow for every tab gives a waiting agent's tab room ahead of the other tabs, after the active tab, and draws the tabs it keeps in their usual order. A waiting tab that still doesn't fit folds into **+N**, which then carries a dot, and its row in the menu carries the **?** mark.

## Narrow and short tiles

A tile switches to a smaller form when its cell gets small, and back when it grows. It never reloads to do so: the content keeps its place, its scroll and anything you typed.

- **Narrow** is under 320 px wide. A story page shows its title, its stage and its Purpose, with More to read the rest. A diff shows only its list of changed files.
- **Short** is under 360 px tall. A story page shows its title, its stage and its next step, which is the first task not yet ticked.
- Dashboards, Notes and the Inbox keep the same rows at every size and scroll.

The tab bar fits itself to the tile's width. Under 420 px wide, names drop their folders. Tabs that don't fit fold into a **+N** button whose menu lists them, and the active tab always shows. In a narrow diff tab, ‹ › leave the bar and become the first items in ⋯; the worktree picker stays in the bar.

## No tile narrower than 250 px

When the window or a split would make a tile narrower than 250 px, the smallest tile folds to a 30 px rail showing its tab's icon and name. The team's nav never collapses to make room: it opens and closes only when you open or close it. A folded tile keeps running. Click its rail to open it again: in a window that is still too narrow it stays open at 250 px, and the next smallest tile folds instead.

When the window widens again, rails open. None of this changes your saved layout. Dragging a divider next to a rail changes only the two tiles beside that divider.

## Keys

With the tiles preview on, these keys act on the tiles of the window you're in. With it off, each keeps what it did before.

- **Focus.** The focused tile draws an accent edge. A tile with a tab bar also tints its bar, and its selected tab takes an accent fill and outline; the other tiles' selected tabs are a raised grey pill. A workspace tile has no tab bar, so it draws the edge alone. <kbd>⌥⌘</kbd> with an arrow focuses the tile beside it that way. At the window's edge it does nothing; it never wraps around.
- **Open.** An HTML or Markdown file you open from the nav, <kbd>⌘P</kbd> or <kbd>⌘K</kbd> opens as a tab of the focused tile, or of the tile focused last when focus is outside the tiles. Never in a workspace tile. A file that is already open is shown and focused where it is, never opened twice; another view of the same file is a tab of its own. When every tile is full, the status line says so. Other files, and links to a heading, open in the viewer as before.
- **Reopen.** <kbd>⇧⌘T</kbd> reopens the tab or tile you closed last, where it was: the same tile, side and size. An agent that is still running comes back on its own session. Focus goes to it and the status line says where it opened. Press it again to walk further back. Each workspace and group remembers its own closed tiles.
- **Pick a tab.** <kbd>⌥⌘1</kbd> to <kbd>⌥⌘8</kbd> pick that tab in the focused tile, and <kbd>⌥⌘9</kbd> the last. <kbd>⇧⌘[</kbd> and <kbd>⇧⌘]</kbd> step to the previous and next tab, wrapping at the ends.
- **Move a tab.** <kbd>⌥⇧⌘</kbd> with an arrow moves the selected tab into the nearest tile that way, or into a new tile of its own when there is none. A tile closes when its last tab leaves, and its neighbour takes the space. <kbd>⌥⇧⌘,</kbd> and <kbd>⌥⇧⌘.</kbd> move the tab earlier or later in its bar.
- **Split.** <kbd>⌘D</kbd> opens a new shell in a new tile right of the focused tile, with focus in it, as one step for layout undo. With focus in a workspace's own terminals, it splits there as before.
- **New shell tab.** <kbd>⌘T</kbd> in a focused tile that holds an agent opens a new shell tab in that tile, in front and focused, and pressing it again opens another there. The shell starts on this Mac, even for an agent on another machine. Anywhere else, <kbd>⌘T</kbd> opens a new terminal tab in the workspace as before.
- **Rename.** <kbd>F2</kbd> renames the selected shell or agent tab in place.
- **New tab.** <kbd>⌥⇧⌘N</kbd> opens the focused tile's + New tab menu.
- **Close a tab.** <kbd>⌘W</kbd> closes the selected tab. An agent's tab closes and the agent keeps running. A shell that is running a job asks first. Closing a tile's last tab closes the tile.
- **Close a tile.** <kbd>⌥⇧⌘W</kbd>, or **Close tile** on a tile's ⋯ menu, closes every tab in the focused tile after one question, and the tile beside takes its space. Cancelling keeps the whole tile. A workspace tile isn't closed this way.
- **Move a tile group.** <kbd>⌃⌥⌘</kbd> with an arrow moves the focused group one step through the layout's columns. <kbd>⌃⌥⌘↑</kbd> and <kbd>⌃⌥⌘↓</kbd> trade places with the group above or below it in its column. <kbd>⌃⌥⌘←</kbd> and <kbd>⌃⌥⌘→</kbd> move it into the next column, above or below the group there by where it sits now; at the window's edge it splits off into a new column of its own, and moving it back rejoins it. A layout of rows works the same way turned on its side. **Move group** on a tile's ⋯ menu has the same four moves. Each group keeps its tabs. Dragging a whole group onto another group's middle joins it there as tabs.
- **Span a tile group.** <kbd>⌃⌘</kbd> with an arrow spans the focused group one band that way, like a table cell's colspan or rowspan: its edge moves out to the next column or row edge at its own height, and the group there gives up just that strip. The opposite arrow gives the band back exactly. A span that takes all of another group covers it: the group is hidden, not closed, its terminals and pages kept as they were, and a chip on the spanning group's header names it ("covering notes.md", with "· ‹agent› needs you" while an agent there waits for you). Click the chip, or press the opposite arrow, to uncover it. A workspace's own tile is never covered. Where there is nothing to span into, nothing changes and the status line says "Nothing to span into here. Drag the divider to resize." **Span** on a tile's ⋯ menu has the same four. For any other size, drag a divider.
- **Even out sizes.** <kbd>⌥⌘=</kbd>, or **Even out sizes** on a tile's ⋯ menu, gives every tile in each split the same share. Double-clicking a divider evens out just the two tiles beside it.
- **Expand, full width and full height.** <kbd>⇧⌘M</kbd> expands the focused tile to fill the tiles' area. <kbd>⌃⇧⌘←</kbd> or <kbd>⌃⇧⌘→</kbd> makes it span its row, and <kbd>⌃⇧⌘↑</kbd> or <kbd>⌃⇧⌘↓</kbd> its column, while the rest keep their sizes. A tab's ⋯ menu has the same three; the one in use reads **Restore the layout**. A chip such as "Full width · 1 hidden" shows while a tile is expanded. Press the key again, click the chip, or press Esc on the chip or a tab bar to restore. The hidden tiles keep running.
- **Move a divider.** <kbd>F6</kbd> stops on the tiles' dividers after the tiles, where the arrow keys move a divider in 5% steps.
- **Undo and redo the layout.** <kbd>⌥⌘Z</kbd> undoes the last layout change in this workspace or group, and <kbd>⌥⇧⌘Z</kbd> redoes it. A join, split, move, span, tab reorder, divider drag, even out, expand, full width or height, or closed tab or tile is one step each, and so is an agent's open into the tiles. After each change the status line offers **Undo** for 10 seconds; the key keeps working after it has gone. If the layout changed since in a way nothing recorded, such as a file opened in a tile, the status line says "Nothing to undo: the layout changed since" and nothing moves. With no step it says "Nothing to undo" or "Nothing to redo". A divider moved by key is not a step. <kbd>⌘Z</kbd> stays with the editor and the terminal.
- **Regions.** <kbd>F6</kbd> moves focus to the window's next region, and <kbd>⇧F6</kbd> to the one before, in this order: the title bar, the team's nav, the tiles, the tiles' dividers, the [pinned edge](pinned-edge.md), the [open-work strip](open-work-strip.md) and the CLI workspace, wrapping at the ends. A region that isn't showing is skipped. Coming back to a region returns focus to where it was in it. For a screen reader, the tiles are the window's main region, named for the workspace or group they show.
- **Dialogs.** While a dialog is open over the tiles, they take no focus or clicks and leave the accessibility tree. When it closes, focus goes back to where it was in them.

## A tile keeps its place

A tile's content stays where it opened. It keeps the team and org it opened in when you switch teams or orgs, and a switch never reloads it.

## One window at a time

A workspace or group shows in one window at a time, and a tile's content runs in one window at a time. CodeSense keeps track of which window shows each one; neither is copied into a second window.

## What happens when you rename or move

With the tiles preview on, a tile follows what it shows when you rename or move it in CodeSense:

- **A file or folder.** Renaming or moving a team's file or folder in the file list, from an agent, or to another team or context repo, updates every tile and tab that shows it or anything in that folder, in every layout of the context repo it left and the one it moved to. Closed tiles you can still reopen follow too.
- **A team.** Renaming a team updates the tiles of its agents, its files and its team dashboards to the new name. The agents stay that team's.
- **Window pins.** A window's pinned tiles follow the same way.

Story pages, diffs, Notes, the Inbox, workspaces and terminals don't name a file or a team, so a rename leaves them as they are, as it does tiles from other teams. If a file moves without CodeSense seeing it, for example in a sync, its tile is kept where it was. Nothing is closed for you.

## What a dashboard tile may do

A dashboard in a tile has the same access as one in the right pane: the same grants, content security policy, theme and bridge. It is still a dashboard tile, though, not the right pane:

- **Its team.** It reads as its file's team. In a story workspace it reads as the story's team. A private or built-in dashboard reads as the team on screen when its tile opened, and keeps that team when you switch.
- **Revealing it.** Revealing the dashboard shows it in its tile and leaves the right pane closed. If its tile is showing another tab, it opens in the right pane instead.
- **Escape.** Pressing Escape in the dashboard moves focus to its tab.
- **Commands.** Its commands are offered while its tile shows it.
- **When it fails.** If it fails to load, the tile keeps its own page instead of switching to your team's built-in Inbox. If its team's dashboards can't be read, the tile says so and offers Retry.
- **Built-in replacements.** A team or private pane with a built-in's id opens in place of that built-in.

With the tiles preview off, dashboards open in the right pane as before.
