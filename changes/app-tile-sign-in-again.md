---
type: added
---

**Sign in again from an app tile.** `codesense.app.signIn()` signs the person in again to the tile's own server after a read or verb answered `needs-login`: the hub's OAuth login, or the server's own sign-in when its hub entry declares `sign_in`. The Gmail example shows **Sign in again** on an expired login, waits while you finish in the browser, then loads your mail; a failed verb now shows the hub's or the server's reason.
