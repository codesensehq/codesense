---
type: added
---

**App tiles read live, and agents see what they show.** A collection in an app's `app.yaml` may now be `mode: live`. A tile inside the package (`apps/<id>/tiles/`, declaring `apps:tile`) reads its app's own server with `codesense.app.read(tool, args)`, which reaches only the read tools the manifest lists, and says what it shows with `codesense.app.view({collection, rows, query, selected, state})`. The new agent tool `tile_read` returns an open app tile's rows, query, selection and view state, plus the reads it was handed; it is held in memory and gone when the tile closes. A live collection with `cache: files` also writes each row it shows as a markdown file under `~/.codesense/users/<user>/cache.noindex/<app>/<collection>/`, outside git and readable only by you, so agents can grep it.
