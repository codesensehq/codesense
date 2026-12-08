---
type: added
---

**Bring the MCP servers you already use into the team's hub.** `mcp_import` lists the servers in your Claude config (top-level and per project), or the ones your team's agents name, with their transport, address or command, a guess at how they log in, and the names (never the values) of their env variables and headers. Importing writes the chosen ones to `config/mcp-servers.yml`: an HTTP server with OAuth, or bearer when its token came from a header or the environment; a local command with its absolute path and its variables passed by reference, which still needs `mcp_approve` before it runs. A server whose arguments look like they hold a secret is not imported. `mcp_list` shows where an imported server came from.
