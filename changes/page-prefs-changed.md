---
type: added
---

**A page hears prefs written by another open copy of itself.** When the same page is open in two places (for example an agent's Inbox card shown both in your Inbox and in the chat at its cursor) and one copy saves its settings with `setPrefs`, every other open copy now gets them through the new `codesense.onPrefsChanged(cb)`. A copy never hears its own write. A card that keeps its answer in prefs can re-render from them, so answering it in one place shows the answer in both.
