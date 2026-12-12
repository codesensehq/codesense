---
type: fixed
---

**Dashboards' typed SDK knows the MCP verbs.** `codesense.d.ts` now declares `mcp.tools` and `mcp.call`, and the Gmail example dashboards check that the MCP, records and subscribe members exist before using them, so they fail cleanly in an older app.
