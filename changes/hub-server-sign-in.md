---
type: added
---

**Sign in again to a server that runs its own login.** A hub entry in `config/mcp-servers.yml` can declare `sign_in`: the tool that starts the server's own sign-in (workspace-mcp's `start_google_auth`), its `args`, and the texts of its sign-in errors in `when`. When the server answers with one of those errors, the call says `needs-login` instead of a generic upstream error, and `mcp_login` calls the declared tool, which opens the browser itself. `mcp_list` and `mcp_status` now show each server's `sign_in` state (`signed-in`, `needs-sign-in` or `unknown`), with when it was last checked.
