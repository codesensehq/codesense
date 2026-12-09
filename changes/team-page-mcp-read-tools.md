---
type: changed
---

**A dashboard in shared team content can now call its team's MCP servers, but only the tools that server's `read_tools` lists.** It declares `mcp:call:<server>` as a private dashboard does. It reaches only servers in its own team's `config/mcp-servers.yml`, and a command server must first be approved on this Mac. A tool not in `read_tools` is refused with a message saying to add it there or to move the page to your Private content. Messages and published dashboards still never hold the capability.
