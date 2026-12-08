---
type: added
---

**Agents can use the tools of a team's MCP servers.** `codesense_search_tools` also finds the tools of the servers in `config/mcp-servers.yml` that are connected, named `<server-id>.<tool>`; `codesense_get_tool_schema` returns such a tool's inputs and `codesense_call_tool` calls it and returns the server's result. A failed call says why with a stable code: `not-granted`, `unknown-server`, `needs-login`, `tool-refused`, `upstream` or `timeout` (a call may take 30 seconds). These tools do not join the tool list. Dashboard tiles go through the same entry point and may call only the read-only tools of a server they are granted.
