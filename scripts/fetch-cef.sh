#!/bin/bash
# SPDX-License-Identifier: MIT
# Fetch the Browser tab's engine (CEF's minimal macOS build) that the app bundle ships, pinned and
# hash-checked like scripts/fetch-pinned.sh's binaries. scripts/fetch-bundled.sh calls it on macOS;
# call that rather than this.
#
# Usage: scripts/fetch-cef.sh <pin> <dest> [--dry-run | [--if-missing] [--from <file>]]
#   --dry-run      print the URL it would fetch and exit
#   --if-missing   accepted for fetch-bundled.sh's sake; an engine whose stamp (.pin-sha256) names
#                  this pin's sha256 is always kept, since the stamp is written only after a checked
#                  archive is laid out whole (and a CI cache restores the same)
#   --from <file>  use a local archive instead of downloading (tests); the SHA-256 check still applies
#
# The pin is key=value lines: version, asset, platform, sha256 and url. The engine is laid out once
# per pin in a store shared by every clone and worktree on the machine ($CODESENSE_CEF_STORE, else
# ~/Library/Caches/codesense/cef, in <store>/<sha256>), and <dest> is a link to it, so each worktree
# costs a link, not 340 MB. The layout is what cef-dll-sys builds against (the package.json tauri
# script and the macOS CI jobs point CEF_PATH at <dest>): the archive's Release directory (the framework) plus cmake, include,
# libcef_dll, CMakeLists.txt, CREDITS.html, and the archive.json naming the archive, which is how
# cef-dll-sys checks the version.
set -euo pipefail

usage() { echo "Usage: $0 <pin> <dest> [--dry-run | [--if-missing] [--from <file>]]" >&2; exit 2; }
[[ $# -ge 2 ]] || usage
root="$(cd "$(dirname "$0")/.." && pwd)"
pin="$1" dest="$2" mode="" from=""
shift 2
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run|--if-missing) [[ -z "$mode" ]] || usage; mode="$1" ;;
    --from) [[ $# -ge 2 ]] || usage; from="$2"; shift ;;
    *) usage ;;
  esac
  shift
done
[[ "$mode" != --dry-run || -z "$from" ]] || usage
[[ "$pin" == /* ]] || pin="$root/$pin"
[[ "$dest" == /* ]] || dest="$root/$dest"

field() {
  local value
  value=$(sed -n "s/^$1=//p" "$pin")
  [[ -n "$value" ]] || { echo "Error: $pin has no $1" >&2; exit 1; }
  printf '%s\n' "$value"
}
asset=$(field asset) sha256=$(field sha256) url=$(field url)
[[ "$url" == https://* ]] || { echo "Error: $pin's url isn't https" >&2; exit 1; }
[[ "$asset" == *.tar.bz2 ]] || { echo "Error: $pin's asset isn't a .tar.bz2" >&2; exit 1; }

if [[ "$mode" == --dry-run ]]; then printf '%s\n' "$url"; exit 0; fi
stamped() { [[ -f "$1/.pin-sha256" && "$(cat "$1/.pin-sha256")" == "$sha256" ]]; }
stamped "$dest" && exit 0
store="${CODESENSE_CEF_STORE:-$HOME/Library/Caches/codesense/cef}"
engine="$store/$sha256"

# <dest> becomes a link to the stored engine, swapped in whole.
link() {
  mkdir -p "$(dirname "$dest")"
  rm -rf "${dest:?}.old"
  [[ ! -e "$dest" && ! -L "$dest" ]] || mv "$dest" "$dest.old"
  ln -s "$engine" "$dest"
  rm -rf "${dest:?}.old"
  echo "The browser engine is in $dest (-> $engine)"
}
if stamped "$engine"; then link; exit 0; fi

work=$(mktemp -d "${TMPDIR:-/tmp}/fetch-cef.XXXXXX")
trap 'rm -rf "${work:?}"' EXIT
if [[ -n "$from" ]]; then
  cp "$from" "$work/$asset"
else
  echo "Fetching the browser engine $(field version) ($url)"
  curl --fail --location --silent --show-error --retry 5 --retry-all-errors \
    --output "$work/$asset" "$url" \
    || { echo "Error: couldn't download $url; run scripts/fetch-bundled.sh again when online" >&2; exit 1; }
fi
got=$(shasum -a 256 "$work/$asset" | cut -d' ' -f1)
[[ "$got" == "$sha256" ]] \
  || { echo "Error: $asset has sha256 $got, but $pin pins $sha256" >&2; exit 1; }

mkdir "$work/x"
tar -xjf "$work/$asset" -C "$work/x"
top="$work/x/${asset%.tar.bz2}"
[[ -d "$top/Release/Chromium Embedded Framework.framework" ]] \
  || { echo "Error: $asset has no Release/Chromium Embedded Framework.framework" >&2; exit 1; }
staged="$work/cef"
mv "$top/Release" "$staged"
for part in cmake include libcef_dll CMakeLists.txt CREDITS.html; do mv "$top/$part" "$staged/"; done
sha1=$(shasum -a 1 "$work/$asset" | cut -d' ' -f1)
printf '{\n  "type": "minimal",\n  "name": "%s",\n  "sha1": "%s"\n}\n' "$asset" "$sha1" > "$staged/archive.json"
printf '%s\n' "$sha256" > "$staged/.pin-sha256"

# Moved into the store whole, so an interrupted fetch never leaves a half-written engine that looks
# current.
mkdir -p "$store"
rm -rf "${engine:?}"
mv "$staged" "$engine"
link
