---
type: fixed
---

**A workspace tile tab keeps its agent's rows after the agent ends.** When an agent ends but the shell in its tab still runs, the tab's ⋯ and right-click menu used to drop Role, Face, Edit agent and Sessions, and offered no Restart. It now keeps them, as the tab's Chat | CLI switch already did, and Restart launches the agent again in that shell with the line it was launched with, as a crashed agent's Restart does. A tab whose process ended restarts as before.
