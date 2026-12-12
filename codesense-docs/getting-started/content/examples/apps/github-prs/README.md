# GitHub PRs (example app)

A repository's open pull requests in a tile that you and any agent can read, with a comment
verb. It was built from the [starter](../starter/README.md) by following
[Make a CodeSense app in 5 minutes](../../../arc-j-mcp/make-an-app.md). Only the manifest, the
tile's four marked places and the fixtures changed.

## Install

1. Set up the GitHub MCP server as a hub entry with the id `github`, and log in
   (`mcp_login github`). If your entry has another id, change `server:` in `app.yaml`.
2. If the server marks no tool read-only, list `list_pull_requests` in that entry's own
   `read_tools`.
3. Copy this folder to `apps/github-prs/` in your **Private** content, and set `OWNER` and
   `REPO` at the top of `tiles/pulls.html`.
4. Call `app_validate {app: "github-prs"}`, then open `tiles/pulls.html` as a tile.

## What it does

- Lists the open pull requests, newest activity first as GitHub returns them, with number,
  author, draft and labels. A detail pane shows the selected one.
- Reads when it opens and when you press Refresh. Keys: ↑/↓ or `j`/`k` move.
- **Comment** posts through the `github-prs.comment` verb, which reaches only
  `add_issue_comment`. A comment is public. An agent drafts it in chat and posts it only after you
  say so. Without `codesense.app.call`, the tile is read-only and shows no comment box.

## What agents can do

- **See:** `tile_read` returns the rows on screen and the selected pull request.
- **Show:** `tile_act github-prs.open {number}`.
- **Act:** `app_call github-prs.comment {owner, repo, number, body}`, after the person agrees.

## Fixtures

- `fixtures/list_pull_requests.json` holds three invented pull requests in `example-org/example-repo`.
- `fixtures/verbs/github-prs.comment.json` holds an invented comment answer.

## Turn it off

Delete the folder.
