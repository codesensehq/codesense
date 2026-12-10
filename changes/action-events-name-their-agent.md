---
type: changed
---

**Every agent action names its agent.** An agent's declared tile actions (`tile_act` with an action the app declares) and its own `app_call` verbs now carry the same `by` (the agent's session and name) on their action events as generic tile actions already did, so agent presence and follow mode can show who did what from one stream.
