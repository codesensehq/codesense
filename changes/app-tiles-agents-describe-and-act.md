---
type: added
---

**Agents can learn an app and drive its tiles.** `app_describe` answers in one call what an app keeps, where its cached rows are written, what each of its tiles can do, its data verbs and a note on how to use it. `tile_act` asks an open app tile to take one of the view actions its `app.yaml` declares, like setting a filter or opening a thread, after checking the action and its arguments. The tile handles it with `codesense.app.onAction` and republishes its view, so `tile_read` shows the result. A view action changes only what you see. Each action carries the agent's one-line `why`, and CodeSense records it with the action for the person following along. `app_validate` now refuses an app without a `how_to` note or with tiles that do not declare their actions.
