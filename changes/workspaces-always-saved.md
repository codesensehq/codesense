---
type: changed
---

**A workspace is saved the moment you make it.** The Save, Discard and Cancel question, the "Unsaved" word and the Save… action are gone, and so is the "Saved" section head. Closing a workspace never asks and keeps it; Delete is the only way one goes, and it stops the agents launched into it. For agents, `workspace_save` and the `discard` option of `workspace_close` are gone. A new `workspace_delete` removes a workspace the agent made itself, and when something is running in it the call is refused until the user has said yes and the agent calls again with `confirm: true`.
