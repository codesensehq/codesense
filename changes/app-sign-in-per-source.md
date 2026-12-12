---
type: added
---

**Sign in again names its source.** `codesense.app.signIn({server})` signs in to one of an app tile's sources: the one a `needs-login` answer names (it carries `server`). With no server it is the tile's only source; a tile with several must name one (`which-source`), and a server the tile does not read is refused (`unknown-source`). `codesense.app.sources()` lists the tile's sources with each one's sign-in state (`signed-in`, `needs-sign-in` or `unknown`) and when it was checked, without connecting anything. The Gmail example's button names the source it signs in to.
