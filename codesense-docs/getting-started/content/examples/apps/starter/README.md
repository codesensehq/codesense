# Starter (app template)

The smallest complete app, for an agent or a person to copy and edit. It has:

- one live collection, `starter-items`;
- one tile, `tiles/items.html`, with a list and a detail pane, which reads `list_items` and publishes what it shows;
- one view action, `starter.open`;
- one verb, `starter.done`.

`fixtures/` holds invented answers for the read and the verb. The guide that walks through it is
[Make a CodeSense app in 5 minutes](../../../arc-j-mcp/make-an-app.md).

## Make it yours

1. Copy this folder to `apps/<id>/` in your Private content, or in a team's content.
2. In `app.yaml`, rename `starter` to `<id>` everywhere. The collection becomes `<id>-…`, and the
   action and verb become `<id>.…`. Set `server` to your MCP connection's id and `read_tools` to
   what the tile reads. Point the verb at that server's write tool.
3. In the tile, change the four marked places: `READ` (the read call), `ROWS` (the answer as
   rows), `DRAW` (one row) and `VERB` (the write). Change the words in `PROBLEMS` to name your
   server.
4. Replace `fixtures/` with invented answers in your server's shape: one file per read tool, and
   one per verb under `fixtures/verbs/`.
5. Call `app_validate {app: "<id>"}` until it says `valid: true`, then open the tile
   (`tile_open file:<path to the tile>`).

Without `codesense.app.call` (a build without the verb gate), the tile stays read-only and shows
no **Mark done** button.

## What agents can do

- **See:** `tile_read` on the tile returns the rows on screen and the selected item.
- **Show:** `tile_act starter.open {id}` selects an item.
- **Act:** `app_call starter.done {id}` marks it done on the server.

## Turn it off

Delete the folder.
