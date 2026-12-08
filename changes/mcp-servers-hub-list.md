---
type: added
---

**Agents can list the MCP servers a team holds.** `mcp_list` and `mcp_status` read `config/mcp-servers.yml` and report each server as `Needs login`, `Connected · N tools` or `Error: <reason>`; a bad entry reports its own error and the others still work.
