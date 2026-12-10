---
type: added
---

**Apps can act, not only read.** A verb in an app's `app.yaml` names the tool it calls on the app's own MCP server, and how its arguments map to the tool's. A tile runs it with `codesense.app.call(verb, args, why)`, and an agent with the new `app_call` tool. Each call reaches only that verb's one tool, its arguments are checked against the ones the manifest declares, and its action event names the app and verb but never the content. A verb declared `confirm: always` asks you first with a confirm sheet, then waits its `hold` (for example `10s`) with Cancel, so you can stop it before anything leaves this Mac; an agent cannot run such a verb yet.
