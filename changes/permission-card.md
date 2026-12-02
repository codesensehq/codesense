---
type: added
---

**Permission cards in agent tiles.** With tiles on, an agent's permission prompt shows as a card in its tile's chat: the edit's first lines or the command it wants to run, then Claude Code's own choices, each answering exactly as typing it in the CLI would; an always-allow choice names the rules it saves. Asks from several agents in a tile stack oldest first behind "+N more", and an ask answered in the CLI, by typing there or by its hook, resolves its card in place. A card offers only "Open its CLI" for an edit longer than the lines it shows, a command past 400 characters or 4 lines, a peek with hidden characters (shown as `[U+XXXX]`), and an ask that came while another was open or doesn't name the CLI session its tab is bound to.
