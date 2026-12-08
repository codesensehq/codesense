---
type: added
---

**A dashboard tile can call an MCP tool.** `codesense.mcp.tools(server)` lists a server's tools and `codesense.mcp.call(server, tool, args)` calls one, for a server the tile holds `mcp:call:<server>` for. With `"codesense"`, a tile runs the read tools that match a page verb, such as `list_sessions`, under that verb's own grant. A call that can't run answers with a typed error (`not-granted`, `unknown-server`, `needs-login`, `tool-refused`, `upstream` or `timeout`) instead of failing.
