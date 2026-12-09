---
type: added
---

**An example Gmail app.** `examples/apps/gmail/` is an app package: copy it to `apps/gmail/` in your Private content and its inbox tile shows your mail, important first, with a thread view, Gmail search, an Inbox, Unread or Sent filter and keyboard navigation. It is read only and reads Gmail only through its declared read tools. Agents see what the tile shows with `tile_read`, grep the messages it has fetched in its cache folder, and open a message or run a search in it with `tile_act gmail.open` and `gmail.filter`.
