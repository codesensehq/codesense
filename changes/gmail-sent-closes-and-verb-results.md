---
type: changed
---

**The Gmail example app closes its compose view after a send.** "Sent" stays up for about 3 seconds so you can see it, then the draft view closes. A new draft opened in the meantime stays open. The app log's record of each app verb an agent drives now says how it ended, `ok`, `failed` or `cancelled`, beside `sent`, so it shows whether Gmail took a send and not only that the call completed.
