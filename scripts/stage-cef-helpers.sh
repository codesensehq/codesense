#!/bin/bash
# SPDX-License-Identifier: MIT
# Build the browser engine's helper and stage its five helper apps, signed, in
# src-tauri/resources/fetched/cef-helpers, where tauri.macos.conf.json's bundle.macOS.files copies
# them into Contents/Frameworks. Tauri's bundler runs this as its beforeBundleCommand, after the app
# is compiled and before the bundle is laid out.
#
# Tauri never signs what `files` copies, so the helpers are signed here, with the identity Tauri
# signs the rest with: $APPLE_SIGNING_IDENTITY, else "-" (ad hoc), as tauri.unsigned.conf.json
# does. The framework itself comes in through bundle.macOS.frameworks, which Tauri signs.
#
# Usage: scripts/stage-cef-helpers.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=SCRIPTDIR/lib/cef-helper-apps.sh
source "$root/scripts/lib/cef-helper-apps.sh"

echo "Building the browser engine's helper"
export CEF_PATH="${CEF_PATH:-$root/src-tauri/resources/fetched/cef}"
(cd "$root" && cargo build --release --locked -p codesense-browser-helper --features engine)
target_dir="${CARGO_TARGET_DIR:-$(cd "$root" && cargo metadata --format-version 1 --no-deps | node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0, "utf8")).target_directory)')}"
helper_bin="$target_dir/release/codesense-browser-helper"
[[ -x "$helper_bin" ]] || { echo "Error: no helper at $helper_bin" >&2; exit 1; }

staged="$root/src-tauri/resources/fetched/cef-helpers"
mkdir -p "$staged"
cef_helper_apps "$helper_bin" "$staged"
bash "$root/scripts/sign-cef-helpers.sh" "$staged" "${APPLE_SIGNING_IDENTITY:--}" "$root/src-tauri/entitlements/cef"
