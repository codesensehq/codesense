# Tile kinds and tabs

_With the tiles preview on, a tile in a team's layout can hold dashboards, files, story pages, diffs, Notes and the Inbox, each in a tab bar of its own. This is a preview: what works today is below, and the rest is still to come._

## Every tile has a tab bar

Each content tile shows one tab bar, whether it holds one tab or five. Each tab has its kind's icon and its name. An HTML file from another team also shows that team's chip, and stays whole when the name is cut off. A cut-off name keeps its full text in the tab's tooltip and in what a screen reader reads. The active tab's own controls sit at the right of the bar, then ⋯ and ✕.

Each tab is paired with its content for a screen reader. A right-click on a tab, or the menu key on a focused tab, opens that tab's menu without switching to it. The menu closes if its tab closes.

Closing or reordering a tab redraws only the bar, so the content in the other tabs keeps running.

Today a tile's content comes from the team's layout file, which an agent can write. There is no way yet to open a new tab from the bar.

## What each kind shows

- **Dashboard.** The page, with no caption of its own.
- **File.** Its name on the tab, with its path in the tooltip. An HTML file opens in its frame and shows where it comes from, and its unread count when it reports one. A Markdown file opens in the Markdown viewer.
- **Story page.** The owning team's story page, named by its story id.
- **Diff.** One of the story's worktrees against its base. The worktree picker and ‹ › (previous and next change) are in the bar. ⋯ holds Open in Finder and Copy path for the picked worktree. For a worktree on another machine, Copy path says "On ‹machine›" and copies that machine's path.
- **Notes** and **Inbox.** The same Notes and Inbox as the right pane. An Inbox tile shows its own org's Inbox.

- **Terminal.** A shell or agent terminal moved out of its workspace, below.

## A terminal in a tile

A terminal that moves into a tile is the same terminal: the same session, the same scrollback, and the same process. It shows in that tile only: it leaves its workspace's tabs and its Hidden tabs, so it is never on screen twice. Opening it again shows the tile that has it. Closing its workspace, or minimizing it, leaves it running. Moving a workspace's only tab into a tile minimizes that workspace. A terminal moves into a tile only in the main window, and one team's tile does not show another team's terminal.

A terminal that no tile shows any more goes back to its workspace's Hidden tabs, where you can see it and end it. That happens after a crash, or when a layout change drops its tile. If its workspace is minimized, the workspace reopens first. With the tiles preview off, a terminal from a tile shows in its workspace's Hidden tabs.

There is no menu or drag yet that moves a terminal into a tile, and a terminal tile beside workspace tiles is not drawn yet. Workspaces stay in the team view for now.

## A tile keeps its place

A tile's content stays where it opened. It keeps the team and org it opened in when you switch teams or orgs, and a switch never reloads it.

## What a dashboard tile may do

A dashboard in a tile has the same access as one in the right pane: the same grants, content security policy, theme and bridge. It is still a dashboard tile, though, not the right pane:

- **Its team.** It reads as its file's team. In a story workspace it reads as the story's team. A private or built-in dashboard reads as the team on screen when its tile opened, and keeps that team when you switch.
- **Revealing it.** Revealing the dashboard shows it in its tile and leaves the right pane closed. If its tile is showing another tab, it opens in the right pane instead.
- **Escape.** Pressing Escape in the dashboard moves focus to its tab.
- **Commands.** Its commands are offered while its tile shows it.
- **When it fails.** If it fails to load, the tile keeps its own page instead of switching to your team's built-in Inbox. If its team's dashboards can't be read, the tile says so and offers Retry.
- **Built-in replacements.** A team or private pane with a built-in's id opens in place of that built-in.

With the tiles preview off, dashboards open in the right pane as before.
