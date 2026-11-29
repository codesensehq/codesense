---
type: fixed
---

**An agent the Foreman launches starts its own work item.** Locally, remotely and in a tab the Foreman opened, the launch now mints a new work item rather than joining the Foreman's, and `agent_team_list` and `agent_team_get` count a session as a running lead only when no running session of its own work item launched it. A lead the Foreman launched before this version keeps the Foreman's work item and is not listed as a running lead while the Foreman runs, until it is relaunched.
