---
type: added
---

**Agents can say what work they are on.** An agent calls `work_group_set {name}` to join or start a work group for the work it is doing, and again when it moves on; an empty name leaves the group. The group is kept for the session's life and shows on the agent's session row as `workGroup`, so the agent roster can group agents by the work they share. The agents it launches are in its group unless they set their own.
