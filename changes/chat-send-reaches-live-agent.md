---
type: fixed
---

**A chat message reaches a running agent after a busy start.** When the app opened while the Mac was busy, it could lose track of the names its running agents were launched under, and a message from an agent's chat failed with "no session". The app now tries again to pick those agents back up, the chat sends to the agent under the name the app lists it by now, and a message addressed by an agent's earlier name or address still reaches it. A send that fails keeps its picture, so Retry sends it.
