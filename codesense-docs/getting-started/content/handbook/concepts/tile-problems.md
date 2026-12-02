# When a tile can't work

_With the tiles preview on, a tile that can't do its job says so in its own body: what went wrong, what still holds, and the one thing to do next. The rest of the layout carries on._

## An agent that crashed

When an agent's run ends with an error, its tile shows "‹agent› exited with an error" with a red mark, and under it:

- **Why it stopped:** its exit code with the agent's own reason, or the signal that stopped it, such as "Stopped by SIGKILL".
- **Who was told:** when another agent launched it, CodeSense sends that lead a note in its inbox once per crash, and the tile says "‹lead› was told at ‹time›."
- **Its last lines:** the last few lines its terminal showed.

Its buttons are **Ask ‹lead›** (opens a message to the lead that launched it), **Restart**, **Open CLI** and **Close tile**. With no lead, Restart comes first. Restart runs the agent again in its shell when the shell still runs; otherwise it opens the launch sheet filled in from the run that crashed. Open CLI shows the agent's terminal in the tile until it crashes again.

The tile's ⋯ has no Stop… while the agent has crashed: nothing is running. Its tab carries the same red mark, so you can spot it with another tab showing.

## An agent whose machine is offline

When the machine an agent runs on goes offline, its tile says "‹machine› is offline. It may still be running there." The agent may well be fine: CodeSense just can't reach it. The tile keeps the last lines it read before the machine went away, greyed.

Its buttons are **Retry** and **Machine settings**, which opens Machines with that machine picked. Stop… in the ⋯ is dimmed until the machine reconnects, and its tab carries the offline mark.

## A view that failed or stopped updating

A dashboard or other view that fails to load shows "This view failed to load." with the error and **Reload**.

A live view that stops getting updates while you look at it shows "Not updating since ‹time›." with a hollow mark, **Reload** and **Open source file**. It waits a few seconds first, so a view that catches up never flickers. What it last showed stays in place underneath.

## A diff whose worktree is gone

When a diff tile's worktree has been removed, often because its story merged, the tile says "This worktree is gone", and "Its story merged in #‹n›." when it did. Its buttons are **Show the PR**, **Show another worktree** (the story's other worktrees, opened in this tile's place) and **Remove**, which closes this tile only.

## A group whose file can't be read

Each named group keeps its layout in a file of its own. When that file can't be read, the Group menu still lists the group, as "‹group› · can't be read", with one action: **Open file**, which shows the file in your file manager so you can look at it or fix it. CodeSense never opens, rewrites or replaces it.

Choosing that group, from the menu or with its ⌃⌘ number, doesn't switch: the tiles you have stay exactly as they are, and the status line says the group can't be read.

## A workspace with every tile closed

When you close every tile of a story's workspace, the workspace says "This workspace is empty." Closing tiles never stops agents, so while the story's agents are still running it names them, as in "Its story lead, ux and design keep running.", and offers:

- **Show agents (N):** opens a tile for each agent running on the story, other teams' agents included.
- **Start story lead**, in its place when no agent is running: opens the launch sheet, with the team's story lead picked when it has one.
- **Open story page.**
- **More ▾ → Reopen closed tile (⇧⌘T):** brings back the tile you closed last.

A story with no story lead yet shows the same actions as an empty terminal in its workspace's cell: **Start an agent** and **Open workspace**.

A workspace that isn't a story's keeps its usual "No workspace open" state.

## While tiles load

When the app starts or a workspace opens, the left nav paints as usual, and each tile shows the last thing it showed, greyed, or a skeleton of its own shape until its content arrives. You never get a blank window or one spinner over everything. A tile still loading after a moment says "Loading".

An agent's tile says **Reconnecting…** while the app starts and finds its agents again, and **Resuming** while a workspace opens and reattaches its terminal. Its agent keeps running the whole time; the label goes once the terminal is back.

An agent the app has no session for says **Resuming** for a few seconds after the app has its sessions, as a just-launched agent may not be listed yet. If it still isn't listed, the tile says "‹name› isn't running." and goes back to the agent as soon as it shows up.

## With tiles off

None of these bodies show: each tile kind shows what it did before.
