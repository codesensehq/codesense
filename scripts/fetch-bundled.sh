#!/bin/bash
# SPDX-License-Identifier: MIT
# Fetch the pinned third-party binaries this host's app bundle ships, through scripts/fetch-pinned.sh.
# The one place that maps a host to its pins: macOS bundles git-ai and the Browser tab's engine
# (CEF, through scripts/fetch-cef.sh, to resources/fetched/cef); Linux bundles git-ai and
# starship (the starship from resources/fetched/, which tauri.linux.conf.json ships as
# resources/starship). Run it before any build or compile of the app, since the build reads
# those resources.
# Usage: scripts/fetch-bundled.sh [--dry-run | --if-missing | --print-pin <name> | --print-dest <name>]
#   --dry-run            print the URL of each binary it would fetch and exit
#   --if-missing         the build's precheck (the Tauri configs' before-commands): fetch only the
#                        binaries that are missing, warn about one that doesn't match its pin, and
#                        fail fast when offline. A starship is checked by the pin stamp beside it
#                        and fetched again when that names another pin (failing when offline), or
#                        when it has none (kept with a warning that it may be stale when offline,
#                        and tried again next run). A host with no pins has nothing to check
#   --print-pin <name>   print the pin of this host's <name> (e.g. starship), relative to the
#                        repository root, and exit; a name this host doesn't ship is refused
#   --print-dest <name>  print where this host's <name> is fetched to, likewise
set -euo pipefail
usage() {
  printf 'Usage: %s [--dry-run | --if-missing | --print-pin <name> | --print-dest <name>]\n' "$0" >&2
  exit 2
}
case "$#:${1:-}" in
  0:|1:--dry-run|1:--if-missing) ;;
  2:--print-pin|2:--print-dest) ;;
  *) usage ;;
esac
os="$(uname -s)" arch="$(uname -m)"
# One entry per binary: name, pin and destination, each relative to the repository root.
case "$os:$arch" in
  Darwin:arm64)
    bundled=(
      "git-ai src-tauri/pins/git-ai-macos-arm64.pin src-tauri/resources/git-ai"
      "cef src-tauri/pins/cef-macos-arm64.pin src-tauri/resources/fetched/cef"
    )
    ;;
  # The engine is pinned for Apple silicon only; an Intel Mac's build fetches its own (cef-dll-sys).
  Darwin:*) bundled=("git-ai src-tauri/pins/git-ai-macos-arm64.pin src-tauri/resources/git-ai") ;;
  Linux:x86_64|Linux:aarch64)
    bundled=(
      "git-ai src-tauri/pins/git-ai-linux-$arch.pin src-tauri/resources/git-ai"
      "starship src-tauri/pins/starship-linux-$arch.pin src-tauri/resources/fetched/starship"
    )
    ;;
  *)
    [[ "${1:-}" != --if-missing ]] || exit 0
    printf 'No pinned binaries for this host: %s %s\n' "$os" "$arch" >&2
    exit 1
    ;;
esac
case "${1:-}" in
  --print-pin|--print-dest)
    for entry in "${bundled[@]}"; do
      read -r name pin dest <<<"$entry"
      [[ "$name" == "$2" ]] || continue
      if [[ "$1" == --print-pin ]]; then printf '%s\n' "$pin"; else printf '%s\n' "$dest"; fi
      exit 0
    done
    printf 'This host does not bundle %s: %s %s\n' "$2" "$os" "$arch" >&2
    exit 1
    ;;
esac
if [[ "${1:-}" == --if-missing ]]; then
  # A retry budget of seconds per pin, not download-retry.sh's minutes: a build waits on this,
  # and offline it should stop the build soon.
  export DOWNLOAD_RETRY_BUDGET="${DOWNLOAD_RETRY_BUDGET:-30}"
fi
for entry in "${bundled[@]}"; do
  read -r name pin dest <<<"$entry"
  if [[ "$name" == cef ]]; then
    # The Browser tab's engine is a directory, not one binary: its own fetcher, same pin checks.
    bash "$(dirname "$0")/fetch-cef.sh" "$pin" "$dest" "$@"
  else
    bash "$(dirname "$0")/fetch-pinned.sh" "$pin" "$dest" "$@"
  fi
done
