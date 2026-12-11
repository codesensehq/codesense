#!/bin/bash
# SPDX-License-Identifier: MIT
# Put the Browser tab's engine (CEF) into a debug CodeSense.app on this Mac: the engine's framework
# and its helper apps go in Contents/Frameworks, where the app's `browser-engine` feature looks for
# them. `tauri build` does this itself, signed (tauri.macos.conf.json, scripts/stage-cef-helpers.sh);
# this does it by hand, unsigned, into a bundle that has no engine yet.
#
# Usage:
#   ./scripts/browser-engine-dev-bundle.sh [--copy] [<CodeSense.app>]
#
# CEF_PATH defaults to the pinned engine scripts/fetch-bundled.sh fetches (resources/fetched/cef).
#
# With no app path, it takes the one bundle under $CARGO_TARGET_DIR (default src-tauri/../target)
# in debug/bundle/macos.
#
# - The helper (crate codesense-browser-helper, feature `engine`) is built in debug and copied into
#   five helper apps: "CodeSense Helper", and " (GPU)", " (Renderer)", " (Plugin)", " (Alerts)".
# - The framework is linked from $CEF_PATH, so the one shared engine download is never copied. Pass
#   --copy for a bundle that runs anywhere (about 340 MB more).
# - Nothing is signed here: the debug app and helpers keep their ad-hoc linker signatures and no
#   hardened runtime, so the engine loads without library validation.
set -euo pipefail

copy=0
app=""
for arg in "$@"; do
  case "$arg" in
    --copy) copy=1 ;;
    -h|--help) sed -n '3,22p' "$0"; exit 0 ;;
    *) app="$arg" ;;
  esac
done

root="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=SCRIPTDIR/lib/cef-helper-apps.sh
source "$root/scripts/lib/cef-helper-apps.sh"
target_dir="${CARGO_TARGET_DIR:-$root/target}"
CEF_PATH="${CEF_PATH:-$root/src-tauri/resources/fetched/cef}"
framework="$CEF_PATH/Chromium Embedded Framework.framework"
[ -d "$framework" ] || { echo "no engine framework at $framework" >&2; exit 1; }

if [ -z "$app" ]; then
  shopt -s nullglob
  found=("$target_dir"/debug/bundle/macos/*.app)
  [ "${#found[@]}" -eq 1 ] || { echo "expected one app in $target_dir/debug/bundle/macos, found ${#found[@]}; pass its path" >&2; exit 1; }
  app="${found[0]}"
fi
[ -d "$app/Contents/MacOS" ] || { echo "$app is not an app bundle" >&2; exit 1; }

echo "building the browser engine's helper"
(cd "$root" && cargo build -p codesense-browser-helper --features engine)
helper_bin="$target_dir/debug/codesense-browser-helper"
[ -x "$helper_bin" ] || { echo "no helper at $helper_bin" >&2; exit 1; }

frameworks="$app/Contents/Frameworks"
mkdir -p "$frameworks"
rm -rf "$frameworks/Chromium Embedded Framework.framework"
if [ "$copy" -eq 1 ]; then
  ditto "$framework" "$frameworks/Chromium Embedded Framework.framework"
else
  ln -s "$framework" "$frameworks/Chromium Embedded Framework.framework"
fi

cef_helper_apps "$helper_bin" "$frameworks"

echo "the browser engine is in $app"
du -sh "$frameworks" 2>/dev/null | sed 's/^/Frameworks: /'
