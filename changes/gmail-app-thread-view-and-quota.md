---
type: fixed
---

**The Gmail example app's thread view stays filled.** Opening a message in the Gmail inbox tile showed it for a moment and then went blank, because the tile read Gmail's thread answer in the wrong shape. It now reads it as the server writes it, and if a thread ever fails to load it keeps the message it already showed and says so. The tile also spends less of Gmail's quota: the list reads headers only, a thread is read once when you open it, Refresh reads only new mail, and a rate limit shows "Gmail is busy, retrying shortly" instead of an error.
