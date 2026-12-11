---
type: added
---

**Agents can use the Browser tab.** An agent you've let use your apps reads a Browser tab's page with `tile_read`: its accessibility tree with refs, plus the URL and title. The page's text is marked untrusted, and password values are never read. With `tile_act` it can click, type (at a pace you can watch), press, scroll, hover, show, and `navigate {url}` to a web page (never a file or this Mac's own servers). It works through the browser's in-process DevTools protocol, never a script in the page. While it acts, the address row shows "‹Name› is driving" with Take over. Your own click, key or scroll in the page, or Take over, stops it at once and keeps what it typed. Agents you haven't let use your apps get `not-present`, as for every tile.
