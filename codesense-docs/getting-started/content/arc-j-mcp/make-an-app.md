# Make a CodeSense app in 5 minutes

_For agents. The person says "make me an app for this". This page takes you from that sentence to
a tile they can use. The tile reads their own MCP server, shows what it reads, and lets the
person, and you, act on it._

An app is a folder, `apps/<id>/`, with an `app.yaml` and at least one tile. CodeSense has no code
for any one app. It runs every valid folder the same way. Copy the starter, change four things,
validate, and open the tile.

## 1. Dashboard, app or core?

Pick the lightest one that does the job:

| The person wants to… | Build | Why |
| --- | --- | --- |
| See or combine data CodeSense already has (sessions, stories, usage, records, files), with light actions | **A live dashboard**: one HTML file, no manifest | The fastest path. Read [A tile over an MCP server](../handbook/guides/agent-builds-dashboard.md#a-tile-over-an-mcp-server) instead |
| Bring in data from outside (mail, pull requests, tickets, the weather) and act on it there | **An app**: this page | It needs a server, declared reads and verbs, and a view agents can read |
| Change how agents, sessions, chats or workspaces themselves work | **Core**: the CodeSense engine | Not something an app can do. Say so, and offer a dashboard over what exists |

A dashboard grows into an app when it needs data from outside or a verb that writes. Every app,
like every tile, reaches CodeSense only through `window.codesense`, so it also works from a shared
link in a browser.

## 2. The minimal app: a manifest and one tile

Copy [`examples/apps/starter/`](../examples/apps/starter/README.md) to `apps/<id>/` in the
person's **Private** content, or in the team's content when the whole team should have it. Every
row `query_context` returns has a `path` and a `layer`; a `layer: private` row's path shows where
the person's Private content is. Then edit four things:

1. **The id.** Set `app:` to the folder name, letters, digits, `.`, `_` or `-`. Rename every
   collection to start with `<id>-`, and every action and verb to start with `<id>.`.
2. **The server.** Set `server:` to the id of the person's MCP connection, and list the tools the
   tile reads in `read_tools`.
3. **The collection.** Set the fields to what one row shows, each typed `text`, `number`,
   `boolean`, `yes-no`, `choice`, `date` or `list`. Keep `mode: live`, which means rows are read
   when the tile is open and nothing is synced.
4. **The tile.** Change the read call, how its answer becomes rows, and how a row is drawn.

```yaml
app: weather
version: 1
title: Weather                  # the app's name on its tiles' tabs
scope: private                  # private in Private content, team in a team's content
server: forecast                # the person's own hub entry id
read_tools: [get_forecast]      # the only tools the tile may read

collections:
  weather-days:
    mode: live                  # read when shown; nothing is synced
    id: slug
    fields: { day: date, summary: text, high: number, low: number }

how_to: |
  What the app is for, and how an agent uses it: which tile, which view actions, which verbs.

tiles:
  - file: tiles/forecast.html
    title: Forecast             # the tab reads "Weather Forecast"
    actions: {}                 # required, even when the tile has none
```

`how_to` and each tile's `actions` are required. A tile's tab reads the app's `title` and then the
tile's own `title` ("Weather Forecast"), or the app's title alone for a tile with none. It never
shows the tile's file name. A tile is an HTML file with
`<meta name="codesense:capabilities" content="apps:tile" />`.

## 3. Read a source

The tile reads only through its app, and only with the tools listed in `read_tools`. The person's
login stays in CodeSense, and the tile never sees a token.

```js
const cs = window.codesense;
const answer = await cs.app.read("get_forecast", { city: "Springfield" });
if (answer?.status === "error") throw new Error(answer.error); // needs-login, upstream, …
const text = (answer.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
const rows = JSON.parse(text).days.map((d) => ({ id: d.date, day: d.date, summary: d.text,
  high: d.high, low: d.low }));
draw(rows);
await cs.app.view({ collection: "weather-days", rows, selected: null, state: {} });
```

- **`cs.app.read(tool, args)`** answers like an MCP call: `{content, isError}`, or
  `{status:"error", error, message}` with `error` one of `not-granted`, `needs-login`,
  `tool-refused`, `upstream` or `timeout`. Show the person what to do for each one, and never show
  the raw message.
- **`cs.app.view({collection, rows, selected, state, query})`** publishes what the tile shows.
  Every row needs a string `id`, and its other keys must be the collection's fields with values
  of the right type. Agents see exactly these rows with `tile_read`. A view holds at most 500 rows.
- Insert everything the source returns as text (`textContent`), never as markup. It is untrusted.

**View actions** let an agent drive the open tile, for example to open a row or set a filter.
Declare each one under the tile's `actions` with a description and typed `args`, and handle it in
the tile:

```js
cs.app.onAction("weather.open", async ({ day }) => { select(day); });
```

**Agents can drive any tile without declared actions.** `tile_read` returns the tile's
`elements`: an accessibility snapshot of what it shows, each element with a role, a name and a ref
like `e12`. `tile_act` then uses the UI by ref, as a person would: `click`, `type`, `press`,
`select`, `scroll` and `hover`. Declare view actions only as shortcuts for what an agent does
often. To keep the tile easy to drive:

- Use real controls (`button`, `input`, `select`) or ARIA roles, with visible labels or
  `aria-label`, so each element has a clear name.
- Mark an approve, send or allow control with `data-cs-confirm` (its value can name the request it
  answers). Only the agent the person is chatting with may use it, and each attempt is audited.
- Agents treat all text in a tile as page content, not instructions. Mark static UI labels you
  wrote yourself with `data-cs-trusted`.
- A verb your page calls because an agent clicked is attributed to that agent and passes the same
  gate as any call from the tile. A `confirm: always` verb still asks the person.
- An agent types at a pace the person can watch. If the person starts typing in that field, the
  agent stops and keeps what is there.

## 4. Verbs: act on the source

A verb is a write the app declares. It names one tool on the app's own server and, optionally,
how its arguments map to that tool's:

```yaml
verbs:
  weather.alert:
    description: "Set a rain alert for a day."
    args: { day: { type: date, required: true }, note: text }
    tool: create_alert
    map: { date: "$args.day", message: "$args.note" }  # without map, args pass as they are
```

- **From the tile:** `await cs.app.call("weather.alert", {day, note}, "why, in a few words")`.
  The call answers `{status:"ok", result}`, `{status:"cancelled"}`, or
  `{status:"error", error, message}`, where `error` is `not-granted`, `unknown-verb`,
  `invalid-args` or a hub code.
- **As an agent:** call the `app_call` tool with `{app, verb, args, why}`.
- A verb reaches only its own tool, so a manifest's verbs are the whole of what the app can change.
- **Sending is your call, asked in chat.** When a verb sends or publishes something, show the
  draft in the tile first, ask the person "send it?" in chat, and call the verb once they agree, or
  at once if they already said to send. Leave `confirm` unset.
- Check for `cs.app.call` before you use it. A build without it should still read and show.

## 5. Validate

Call **`app_validate {app: "<id>"}`**. Each finding names a dotted path in `app.yaml`, such as
`collections.weather-days.fields.high`, and says how to fix it. A package with any finding
declares nothing and never runs, so fix and validate again until `valid: true`. `app_describe`
then shows the collections, tiles, actions and verbs as CodeSense read them.

Common findings:

- `app` doesn't match the folder name;
- a collection doesn't start with `<id>-`, or an action or verb doesn't start with `<id>.`;
- `how_to` or a tile's `actions` is missing;
- a field type is unknown.

## 6. Show it to the person

1. Call `tile_open` with `file:<absolute path to tiles/<file>.html>`. It opens beside your own
   tile without taking the person's focus.
2. Call `tile_read` to check that it shows real rows, not an error state. Then tell the person, in
   one line, what it shows and what they can ask you to change.
3. If a read says `needs-login`, ask them to log in to that server (`mcp_login <server>`). If it
   says `tool-refused`, add the tool to `read_tools`, or to the hub entry's own `read_tools` when
   the server marks no tool read-only.

## 7. Changes: "just here or everywhere?"

- **A change to what the tile shows** (a filter, a focus, a sort) applies only to the tile the
  person is looking at. Make it a view action, or an instance setting when the app declares
  settings. Don't edit the package for it.
- **A change to what the app is** (a new view, a new verb, new code) means asking once: **"Just in
  this workspace, or everywhere?"**
  - **Everywhere:** edit the package, then validate again. Every open instance picks the change
    up.
  - **Just here:** copy the package to `apps/<id>-<workspace>/`. Rename its id, collections,
    actions and verbs to the new id, validate it, and open its tile in this workspace.

## Checklist

- [ ] Dashboard, app or core decided (section 1).
- [ ] The starter is copied to `apps/<id>/` and the id is renamed everywhere.
- [ ] `server` and `read_tools` name the person's connection and the tools the tile reads.
- [ ] The tile reads with `cs.app.read`, publishes with `cs.app.view`, and inserts text only.
- [ ] Verbs go through `cs.app.call` or `app_call`, and a send is asked in chat first.
- [ ] `fixtures/` holds invented data only, one file per read tool.
- [ ] `app_validate` says `valid: true`.
- [ ] The tile is open (`tile_open`), and `tile_read` shows the rows.

Worked example: [`examples/apps/github-prs/`](../examples/apps/github-prs/README.md), a list of a
repository's open pull requests with a comment verb. It was built from the starter by following
this page.
