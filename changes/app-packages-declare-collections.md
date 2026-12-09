---
type: added
---

**App packages declare their own records collections.** A folder `apps/<id>/` with an `app.yaml` in your Private content or a team's content now declares that app's collections. Each collection is `cached` (a copy that only the app's sync writes) or `owned` (what you and your agents add, with history), and the app also gets an `<id>-sync` collection for its settings and status. Agents and pages read these collections with the records tools as they do any other. A package that breaks a rule declares nothing, and a collection name declared in two places is served by neither, with an error naming both. Records fields can now have the type `list`, a list of text values.
