# Terminals

_A terminal per worktree with your login shell and dotfiles: tabs, tiles, the overlays over them, and sessions that outlive the app._

Every workspace in CodeSense has real terminals: a full PTY with xterm.js, clickable links and WebGL rendering. It isn't a simulated console. Anything you run in Terminal.app or iTerm runs here, including `make`, your scripts and any agent CLI. On Linux, terminals draw with xterm.js's DOM renderer instead of WebGL; start CodeSense with `CODESENSE_TERMINAL_RENDERER=webgl` to try WebGL there, or `CODESENSE_TERMINAL_RENDERER=dom` to use the DOM renderer anywhere.

## Your shell, your config

A CodeSense terminal starts your **login shell** in the workspace's folder, which for a story is its worktree. zsh, bash and fish are supported. CodeSense uses `$SHELL`, then your account's login shell, and falls back to zsh. To pick another, enter its path in **Terminal shell** in **Settings → General**; leave it blank to keep the detected one.

Your own startup files load, so your `PATH`, aliases, functions and prompt are all there. zsh reads `.zshenv`, `.zprofile`, `.zshrc` and `.zlogin`. bash reads what a login bash reads (`/etc/profile`, then the first of `~/.bash_profile`, `~/.bash_login` or `~/.profile`), or `~/.bashrc` if you keep everything there. fish starts as a login shell.

CodeSense adds only a little on top:

- `~/.codesense/bin` goes first on `PATH`. It holds `codesense-bridge`, the MCP bridge agents use.
- A few variables such as `CODESENSE_TAB_SESSION_ID` and `CODESENSE_API_PORT` identify the tab to CodeSense.
- `claude` and `codex` start connected to CodeSense: its MCP tools, its status hooks and, for Claude, its new-mail hooks. On this Mac, `opencode` does too, through CodeSense's plugin. `command claude` runs the plain CLI. See [MCP tools for agents](mcp-tools.md#claude-and-codex-typed-in-any-codesense-tab).
- `TERM=xterm-256color`.

> **Commands CodeSense runs use a POSIX shell**
>
> Commands CodeSense runs for you, such as worktree setup, run in your shell when it's zsh or bash. If your shell is fish, they run in zsh, because they're written for a POSIX shell.

> **Beta**
>
> A tab's status dot follows Claude Code and Codex, whether CodeSense launched them or you typed them, on this Mac or on a machine, and OpenCode on this Mac.

See [Run your own tools and scripts in a worktree](../guides/your-own-tools.md) for a walkthrough.

## Tabs and tiles

A workspace can hold several terminal tabs. Split them into tiles to watch several agents or shells at once, drag to split, and arrange tiles as columns, rows or a grid.

| Shortcut | Does |
|---|---|
| <kbd>⌘\\</kbd> | Toggle the terminal |
| <kbd>⌘⇧L</kbd> | Cycle the tile layout (columns, rows, grid) |
| <kbd>⌘⇧M</kbd> | Expand in and out: the focused tile fills the area, then shows all its tabs at once, then steps back out to one tab and to all your workspaces, turning round at each end. With one tab it's a plain expand and restore. A brief note names where you are. In all tabs, drag a divider to resize, double-click it to even the pair |
| <kbd>⌘⇧]</kbd> / <kbd>⌘⇧[</kbd> | Next or previous terminal tab |
| <kbd>⌘⌥</kbd> + arrow | Focus the pane in that direction |
| <kbd>⌘T</kbd> | New terminal tab in the focused tile |
| <kbd>⌘D</kbd> | Split: a new terminal beside the focused one |
| <kbd>⌘⇧N</kbd> | New terminal on another machine |
| <kbd>⌘W</kbd> | Close the tab: Hide if something is running, End if it's idle |
| <kbd>⌘⇧T</kbd> | Reopen the last closed tab (a Hidden tab comes back running; an Ended one opens a fresh shell in the same place) |
| <kbd>F2</kbd> | Rename the tab whose pill has keyboard focus (in the terminal itself, F2 goes to the program) |
| <kbd>⌘F</kbd> | Find in the terminal: <kbd>⏎</kbd> / <kbd>⇧⏎</kbd> next or previous, **Aa** match case, <kbd>Esc</kbd> closes |
| <kbd>⌘⇧K</kbd> | Clear the terminal (skipped while a full-screen program is running) |
| <kbd>⌘⌥1</kbd>…<kbd>⌘⌥8</kbd> | Jump to tab 1–8 in the focused tile; <kbd>⌘⌥9</kbd> jumps to the last tab |
| <kbd>⌘⇧J</kbd> | Jump to what needs you: a waiting question, a permission prompt or a crashed tab, across all workspaces |

Each team remembers whether its terminal tray is showing. The shortcuts are listed and can be changed in **Settings → Shortcuts**.

On a Mac the terminal shortcuts use <kbd>⌘</kbd>, never <kbd>⌃</kbd>: Control chords like <kbd>⌃T</kbd>, <kbd>⌃F</kbd> and <kbd>⌃K</kbd> always go to the shell. <kbd>⌘1</kbd>…<kbd>⌘9</kbd> jump between workspaces.

A shortcut you set in **Settings → Shortcuts** can also hold <kbd>⌃</kbd> with <kbd>⌘</kbd>, for example <kbd>⌃⌥⌘→</kbd>. It shows its <kbd>⌃</kbd> there, fires only with both keys held, takes the key ahead of a plain <kbd>⌘</kbd> shortcut on it, and, for an action that leaves a terminal only on a <kbd>⌘</kbd> chord, never fires from one. These chords work on a Mac only, so elsewhere Settings won't record one.

With tiles on, a workspace and its terminals can open in a window of their own, and keep running when they move: see [Windows](windows.md).

### Terminals in tiles

With tiles on, the tile host draws every terminal, so each terminal has a single pane on screen. That holds whether it sits in a workspace or in a tile of its own. Moving a tab into a tile moves that pane; the program keeps running.

Closing a tile's tab works the way the tab's kind suggests:

- **A shell** ends. If a job is running, CodeSense names it and asks first. **Cancel** keeps the tile, the tab and the program. If CodeSense can't tell what is running, it asks anyway.
- **An agent** keeps running and goes back to its workspace's **Hidden** tabs, where you can bring it back. Use **Stop…** to end it.

A tile emptied by its last close leaves the layout.

A terminal moves into a tile only in the main window, until terminals can move between windows. In another window the move is refused, with a note saying why.

### Agents in tiles

An agent in a tile shows its chat over its terminal. The agent's tab in the tile's bar has a **Chat | CLI** switch, drawn as two icons, and <kbd>⌘I</kbd> flips the focused tile between them. The terminal keeps running under the chat, so nothing is lost while it's covered: the switch's CLI side counts the lines that arrived, and they're all there when you switch back. Back on the CLI, a **Show first new line** pill scrolls to where those lines start. It stays until you type in the terminal or scroll it. The first time you see an agent's chat in a tile, a tip above the composer says the CLI is one click away; once you dismiss it, it doesn't come back.

The agent's tab wears its face with its status mark, and a chip with its team when it's from another team than the one on screen. When a name is cut off, the name shrinks and the chip stays whole. One tile can hold agents from different teams, and opening one never switches team. The tab's tooltip adds the agent's model, its folder and what it's doing now. A tab that needs you is underlined in the needs colour, and a tab that opens behind the shown one has a dot until you show it. Under 560 px wide, an agent's tab that isn't shown is just its face and mark. Tabs that don't fit fold into **+N**, which wears the most urgent mark among them. Summary, Editor and Diff are always in the tab's **⋯**, so a narrow tile's bar keeps only the tab, the switch, ⋯ and ✕.

The Chat icon counts the agent's unread messages. A violet count beside it is your unread posts in the workspace's Party chat, the same on every agent's tab in that workspace. In the chat's head, **Dev | Party** switches between the agent's own chat and the workspace's Party chat, and opening Party clears that count.

One row above the message box says what the agent is doing: its state, how long it's been in it and its latest progress note. Waiting on your answer, it reads **Waiting for you** with the question, which you answer in the chat. At a permission prompt it reads **Input needed** with **Open its CLI**: answer it in the CLI. A Claude Code agent's permission ask shows a card in its place. A crashed agent's row offers **Restart**, and its message box closes until it runs again. What needs you is the same set that the Inbox and the other needs-you counts read. Only the focused tile's row is read out by a screen reader as it changes.

When a Claude Code agent asks for permission, its chat shows a card in place of **Input needed**. The card names the agent and when it asked, then shows what it wants to do before any choice: the first 6 lines of a file edit, with the file's path and how many lines are left, or the command it wants to run. A Write says **Writes the whole file**, and an edit that replaces every match of its text says how many it replaces. Below that are Claude Code's own choices: **Allow once**, the second choice when the card can name what it grants (**Always allow** with the rules it saves **in this project**, such as **Always allow Bash(npm test:\*) in this project**, or **Allow edits for this session (accept edits)**), and **No, tell it what to do**. Clicking one answers the agent exactly as typing that choice in its CLI would. **Open its CLI** switches the tile to the agent's terminal instead.

Some asks offer only **Open its CLI**, so nothing is allowed unseen:

- An edit longer than the 6 lines the card shows, or one too long for the hook to carry whole. The card says **Only part of the change shows here**.
- A command longer than 400 characters or 4 lines. The card says which: **Cut at 400 characters** or **Cut at 4 lines**. A carriage return and a Unicode line or paragraph separator count as line breaks.
- A command, edit or path with hidden characters: control characters other than newline and tab, format characters such as bidirectional controls, zero-width characters, soft hyphens and tags, line separators, private-use and unassigned characters, and characters that are ignored when shown, such as variation selectors and Hangul fillers. The card shows each one as `[U+XXXX]`. An emoji written with a variation selector or a joiner counts too.
- An ask that comes while the agent's last ask is still open, with nothing between that answered it, or, once the tab is bound to the first CLI session a hook names, one that names another CLI session or none. The card says why.
- An ask with nothing to show, and a Codex agent's ask.

Two limits remain in how a card binds to its agent. A tab that bound to a forged or dead CLI session stays bound until the tab closes, not until that session ends a turn, so its later asks are held and the CLI is where to answer them. Before any hook has named a session, an ask with no session id still opens a live card.

When several agents in a tile ask at once, the agent tab the tile shows holds all their cards, oldest first. The first is open and the rest wait behind **+N more ▾**. Answering a card shows the next one in its place. If you answer an ask in the agent's CLI instead, typing there or with a hook that clears it, its card resolves in place, with **Allowed in its CLI** or **Answered in its CLI**, and its buttons go. A card you answered reads **Answered here**. If the answer can't reach the agent, the card shows again, or says **Couldn't answer — open its CLI**. An agent that exits takes its card with it.

In a tile under 320 px wide or 360 px tall, an ask shows as one line instead: the agent and what it asks, such as **design: edit mockups.html**, **+N** when more asks wait, and **Review**. The line names a file by its name alone; hover it for the full path, and a screen reader reads the full path too. A command is shortened to fit; a file name never is. When the line runs out of room, the agent's name shortens first, then **Review** becomes an icon, then the line wraps to two. **Review** opens the full card in place, oldest ask first, and focuses what the agent wants to change; it stays open if the tile grows or shrinks, until you answer, press <kbd>Esc</kbd> inside it, or the ask clears. <kbd>Esc</kbd> in the message box still interrupts the agent. An ask answered in its CLI takes its line with it.

Another agent can answer an ask too, with the MCP tools `permission_ask_read` and `permission_answer`, when tiles are on. It must run in a CodeSense tab on this Mac, in the asking agent's team, and be neither the asker nor in its launch chain: it didn't launch the asker, directly or through others, and the asker didn't launch it. When a launch chain can't be followed, as after a restart, the answer is refused. A CLI a person started by hand in a tab they opened is answered only by a person. It may pick only a choice that answers this ask alone: **No, tell it what to do**, or **Allow once** for a command or a file edit it can read in full. A choice that holds after this ask, and an allow of anything else (another tool's call, a plan, or a call too long to show whole), is for a person, on the card or in the CLI. The preview it reads is the asking agent's own report of its call, so it reads the asker's screen with `read_terminal_tab` before it allows. Its answer types the same keystroke the card would, once, and the card reads **Answered by** with the agent's name and its choice. The asking agent's conversation records it. A refused answer types nothing and says why.

A tile remembers the view you last chose in it, on this Mac. An agent whose tile opens again, after a move or a restart, opens on that view. Outside tiles, a reattached tab still opens on its CLI.

An agent that runs headless has no terminal. Its tile shows the run's output, with no message box and no switch.

The tab's **⋯** menu adds the agent's rows after the tab's own:

- **Summary** opens the run's result.
- **Open in** your editor opens the agent's worktree, when you've set an editor.
- **Diff** opens the story worktree's changes as a tab in the same tile.
- **Agent page** opens the team's agent page, when the team has one.
- **Stop…** comes last and asks first. On a machine that's offline it's dimmed, with the reason. An agent that has failed shows **Close tile** in its place. The Foreman's tile has no **Stop…**.

## Over the terminal

These tools float over the focused terminal tile, so you can look at an agent's work without leaving its terminal. Each one belongs to the tile's active tab. Turn them on with the shortcut or from the tile's **View options** menu.

| Shortcut | Tool | What it's for |
|---|---|---|
| <kbd>⌘⇧D</kbd> | **Source diff** | Review the worktree's changes: the whole branch or only what's uncommitted, file by file, as a tree or a flat list. It's for reading only. There's no commit, publish or sync here, and nothing you do in it is sent to the agent. Press <kbd>e</kbd> to open the file in the code editor. |
| <kbd>⌘⇧C</kbd> | **Code editor** | Edit the worktree's files: a file tree, tabs, find and replace, multiple cursors, a change gutter against `HEAD`, <kbd>⌘P</kbd> to open a file and <kbd>⌃G</kbd> to go to a line. A save never overwrites a change that landed underneath you; you get a merge view instead. |
| <kbd>⌘⇧H</kbd> | **Story in chat** | In a story or epic workspace, every agent's chat pins the story first: its id, title, stage, where it runs and who has it. Click the pin or press <kbd>⌘⇧H</kbd> to read the whole story (on an epic, its README) in the chat's place, refreshed as the file changes, with what changed since you last opened it highlighted. On the agent's CLI, <kbd>⌘⇧H</kbd> flips to the chat with the story open; on a shell tab it opens the story in the viewer. <kbd>⌘⇧U</kbd> (**Open Story in Viewer**) opens it in the viewer from any tab, and a shell tab's caption has the same button. |
| <kbd>⌘I</kbd> | **Inbox** | This tab's inbox, docked beside its terminal: everything the session sent and received, what was typed into it, and what it holds through a role. Reading here doesn't mark anything read. <kbd>⌘⇧I</kbd> opens your Inbox, for every session, in the right pane. |

Source diff and the code editor work the same on a worktree on a remote machine.

## Output is never lost to the UI

The terminal process, not the view, owns the session. Switching teams or tabs, or closing a tile, doesn't lose a running agent's output. If the app's window reloads or crashes, CodeSense re-attaches to the terminals that are still running.

Each terminal keeps 5,000 lines of history by default. Change it with **Terminal scrollback** in **Settings → General** (1,000 to 50,000, or Maximum).

New tabs open instantly because CodeSense keeps a few shells warm in the background. Set the count with **Warm terminal pool size** in **Settings → General** (0 to 5, default 2).

## Closing the window vs quitting

By default, closing the window keeps CodeSense running in the background. The MCP host, sync and any running agents keep going, and clicking the dock icon brings the window back. To make closing quit instead, turn on **Quit on window close** in **Settings → General**.

On Linux there is no dock icon, so the window comes back from the terminal server's tray icon instead: turn on **Show terminal server in the tray** in **Settings → General**, then choose **Open CodeSense** from the icon's menu. Closing the window keeps CodeSense running only while that icon shows; otherwise closing quits, so the window is never left hidden with no way back. The icon needs the AppIndicator library (the deb and rpm packages install it, and the AppImage bundles it), and stock GNOME needs the AppIndicator extension to show tray icons at all. Opening CodeSense again from the launcher while it runs in the background starts a second copy rather than showing the first.

Windows works the same way, with the icon in the notification area by the clock: turn on **Show terminal server in the tray** in **Settings → General**, then choose **Open CodeSense** from the icon's menu (a left click opens it, and hovering shows the terminal server's status). Closing the window keeps CodeSense running only while that setting is on; otherwise closing quits. If you don't see it, it may be under the Show hidden icons arrow (^) by the clock. Opening CodeSense again from the Start menu while it runs in the background starts a second copy rather than showing the first.

Quitting CodeSense (<kbd>⌘Q</kbd>) closes the app but not your terminals. They run in a separate process, the terminal server (`codesense-session-server`), which keeps running after you quit, so agents carry on working. The next time you open CodeSense it reconnects, and your tabs come back with everything that ran while it was closed. Restarting your Mac ends them. On a remote machine the terminal server runs in your account there, so its sessions keep going while your Mac sleeps or restarts.

If the terminal server can't start, terminals still open but run inside the app and close when you quit. If one left by another version of CodeSense is still running, CodeSense asks to restart it, which ends the terminals it runs. To stop it yourself, quit CodeSense, then run this in Terminal. It ends every terminal session and agent still running in it, and matches only the server itself:

```sh
pkill -f '/codesense-session-server[^ ]* --(resources|emulator|root) '
```

## Background agents

An agent launched headless, or from a page, runs with no visible tab. The **Agents** panel lists live agent sessions with their status. Each agent's row has a **Stop** that stops that agent.

To stop a page or routine from flooding your machine, background agents are capped. The **Background agent limit** in **Settings → General** is Auto (6), 2, 4, 6 or 8. Tabs you have open don't count toward it.

## Agents can use terminals too

Agents launched from CodeSense can open a terminal tab in an open workspace, run a command in it, and read the output back, for example to start a dev server and watch its logs. See [MCP tools for agents](mcp-tools.md).

The full guide ships in the app's docs: **Terminals & machines → Terminal tabs**.
