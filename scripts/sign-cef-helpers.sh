#!/bin/bash
# SPDX-License-Identifier: MIT
# Sign the browser engine's parts, inside-out and never with --deep: the framework's libraries,
# then the framework (when present), then each helper app with its own entitlements. The app
# around them is left to its own signing step (Tauri's, or the caller's), which seals these as
# they are.
#
# Usage: scripts/sign-cef-helpers.sh <CodeSense.app | dir> <identity> <entitlements dir>
#   <CodeSense.app | dir>  an app (its Contents/Frameworks is signed) or a directory holding the
#                          helper apps, as scripts/stage-cef-helpers.sh stages them
#   <identity>             a codesign identity, or "-" for ad hoc
#   <entitlements dir>     helper.plist, gpu.plist, renderer.plist, plugin.plist, alerts.plist
#                          (src-tauri/entitlements/cef)
#
# A real identity signs with the hardened runtime and a secure timestamp, as notarisation needs.
# Ad hoc signs without the hardened runtime: an ad hoc signature has no Team ID, so the runtime's
# library validation would refuse to load the framework (tauri.unsigned.conf.json turns the
# runtime off for the app too).
set -euo pipefail
# shellcheck source=SCRIPTDIR/lib/cef-helper-apps.sh
source "$(dirname "$0")/lib/cef-helper-apps.sh"

[[ $# -eq 3 ]] || { sed -n '8,13p' "$0" | sed 's/^# //' >&2; exit 2; }
target="$1" identity="$2" entitlements="$3"
[[ -n "$identity" ]] || { echo "Error: an empty identity; pass - for ad hoc" >&2; exit 2; }
dir="$target"
[[ "$target" != *.app ]] || dir="$target/Contents/Frameworks"
[[ -d "$dir" ]] || { echo "Error: no $dir" >&2; exit 1; }

sign=(codesign --force --sign "$identity")
[[ "$identity" == - ]] || sign+=(--options runtime --timestamp)

framework="$dir/Chromium Embedded Framework.framework"
if [[ -d "$framework" ]]; then
  shopt -s nullglob
  for lib in "$framework/Libraries/"*.dylib; do "${sign[@]}" "$lib"; done
  shopt -u nullglob
  "${sign[@]}" "$framework"
fi

for suffix in "${CEF_HELPER_SUFFIXES[@]}"; do
  app="$dir/CodeSense Helper$suffix.app"
  [[ -d "$app" ]] || { echo "Error: no $app" >&2; exit 1; }
  plist="$entitlements/$(cef_helper_role "$suffix").plist"
  [[ -f "$plist" ]] || { echo "Error: no $plist" >&2; exit 1; }
  "${sign[@]}" --entitlements "$plist" "$app"
done
echo "Signed the browser engine's helpers in $dir ($([[ "$identity" == - ]] && echo ad hoc || echo with the hardened runtime))"
