---
type: changed
---

**Dashboard tiles call a team's MCP servers for real.** `mcp.tools(server)` lists the tools of a granted server that a tile may call (the read-only ones), and `mcp.call(server, tool, args)` calls one through the same hub entry point agents use and returns the server's result. Failures keep their codes: `not-granted`, `unknown-server`, `needs-login`, `tool-refused`, `upstream` or `timeout`.
