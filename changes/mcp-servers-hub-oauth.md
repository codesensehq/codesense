---
type: added
---

**Agents can log in to OAuth MCP servers.** `mcp_login` opens the browser to the server's sign-in page and stores the login in the Keychain; it asks the person first, like other tools that act on their behalf. It uses the `client_id` a team lists in `config/mcp-servers.yml` when there is one, else registers CodeSense as a client with the server. A login near its end is refreshed before it is used; the server shows `Needs login` only when the refresh is refused, and a server that is merely down shows an error.
