---
type: added
---

**A role speaks in chat as itself.** A session that holds a role posts as the role, with the role's name (and a persona name when it has one), its face and a role chip, and hovering the name says which session holds it and on which build; `workspace_chat_send` takes `asRole` to choose among several held roles. A role keeps one read position per chat, so a new holder carries on where the last stopped. `@name` reaches a role before a session (`@role:x` and `@session:x` always say which), an `@coordinator` post wakes the role's holder, and the thread says when a role "handed off to a fresh session", "went quiet" or "is back". The `@` list offers the repo's roles first.
