---
type: added
---

**A team's MCP servers can be local commands.** An entry in `config/mcp-servers.yml` can give a `command` (with `args`, `env` and `cwd`) instead of a `url`. Such a server starts only after the person approves its exact command line with `mcp_approve`; until then `mcp_list` shows `Needs approval` with the command and the names of its variables. Once approved it starts on first use, restarts after a crash with a growing wait (1 s up to a minute), stops after ten minutes unused, and is stopped when the app quits. Its last stderr line, with anything that looks like a secret hidden, explains an error. `env` values are `"$NAME"` references to the app's environment or plain values that are not secrets: secrets belong in your environment or launcher script, never in the file. `read_tools` lists tools a dashboard tile may call although the server does not mark them read-only.
