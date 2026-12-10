# Gmail (example app)

Your Gmail inbox in a tile, important mail first, that any agent can read and drive. It is an
app package written to the app spec: a manifest, one tile and fake fixtures. CodeSense has no
Gmail code; the engine runs this folder like any other app.

**Draft first.** The app changes Gmail only through two verbs. `gmail.draft` creates or updates
a real Gmail draft, and `gmail.send` sends an existing draft as it stands, by its id alone. So
nothing is ever sent that was not first a draft you could see. Archive and labels come later.

## What it shows

- **Important** first: starred threads, threads Gmail marks important, and unread mail from a
  person (not a list or a no-reply address) sent to you. Each one says why. **Everything** lists
  every thread, newest first.
- A thread's messages oldest first, as plain text, with attachment names and sizes, and a detail
  pane with its labels, message count and thread id.
- Gmail search in the search box (`from:`, `has:attachment` and so on), and an Inbox, Unread or
  Sent filter. Keys: `j` and `k` or the arrows move, Enter opens, Esc goes back, `/` searches.
- It reads Gmail when it opens, when you press Refresh, and every minute while it is visible.

## Settings

Each inbox tile keeps its own settings, kept on your Mac outside every repo. You, or an agent
with `tile_settings`, can change them:

- `focusSenders`: addresses or domains (`ada@example.com`, `example.com`) whose mail is always
  important.
- `focusLabels`: Gmail labels whose threads are always important.
- `filter`: `inbox`, `unread` or `sent`. The label menu saves it.
- `sort`: `important-first`, `newest` or `unread-first`. The tabs save it.
- `userEmail`: your Google address, for a server that asks for it.

## Install

1. Set up the `workspace-mcp` Google Workspace server as a hub entry with the id
   `google-workspace`, and log in (`mcp_login google-workspace`). If your entry has another id,
   change `server:` in `app.yaml`.
2. List the four read tools in that entry's own `read_tools`, because `workspace-mcp` marks no
   tool read-only: `search_gmail_messages`, `get_gmail_messages_content_batch`,
   `get_gmail_thread_content` and `list_gmail_labels`.
3. Copy this folder to `apps/gmail/` in your **Private** content (or ask an agent to), then open
   `apps/gmail/tiles/inbox.html` as a tile.
4. Optional: set `userEmail` in the tile's settings when the tile says the server asks for your
   address (a multi-user `workspace-mcp` setup). Without it, the tile takes the address
   most of your inbox mail is sent to.

It uses the same `google-workspace` server and tools as the Gmail sync dashboard, so a server
that already works there needs no new setup beyond the two read tools that dashboard does not
use. Unread, starred and important come from Gmail searches (`is:unread`, `is:starred`,
`is:important`), as the sync dashboard learns unread.

**Turn it off** by deleting the folder. The files it cached for agents stay in
`~/.codesense/users/<user>/cache.noindex/gmail/` until you delete them; they are copies.

## Read state

Opening an unread thread marks it read in Gmail, as Gmail does: one call per thread, through the
`gmail.markRead` verb, which only removes the `UNREAD` label. **Mark unread** in the thread puts
it back. If Gmail refuses, the row goes back as it was and the thread says so. When an agent
opens a thread to show you something, it stays unread unless the agent was asked to mark it read.
These verbs call `batch_modify_gmail_message_labels`, a write tool: the app's verb gate admits it
for these verbs only, so the hub entry's `read_tools` need not list it, but your `workspace-mcp`
must run with Gmail write permission (`gmail:full`, or a scope that allows label changes).

## What agents can do

- **Write mail, in the open:** an agent creates the draft with `app_call gmail.draft`, shows it
  in the tile with `tile_act gmail.showDraft`, asks you in chat, and only then sends it with
  `app_call gmail.send {draftId}`. If you already told it to send, it does not ask again. You can
  also reply, edit and send from the tile yourself; Send saves your edits to the draft first.

- **See:** `tile_read` on the tile returns the rows on screen, the selected thread and message,
  and the search and filter.
- **Search:** every message the tile has fetched is a markdown file under
  `~/.codesense/users/<user>/cache.noindex/gmail/gmail-messages/`, headers as frontmatter and the
  text body below, so an agent can grep it. `app_describe gmail` gives the exact path.
- **Control:** `tile_act gmail.open {messageId}` opens a message for you, and
  `tile_act gmail.filter {query, label}` runs a search. Then `tile_read` confirms what you see.

Anything a tile shows is copied into the transcript of an agent that reads it.

## Fixtures

`fixtures/` holds one file per read tool, `workspace-mcp` text answers for 40 invented messages
in 15 threads, all at `example.com`. The pane-harness spec
`tests/pane-harness/gmail-app-inbox.spec.ts` runs the tile against them.
