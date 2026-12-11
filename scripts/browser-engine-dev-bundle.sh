#!/bin/bash
# SPDX-License-Identifier: MIT
# Put the Browser tab's engine (CEF) into a built CodeSense.app, for a local debug build on this
# Mac: the engine's framework and its helper apps go in Contents/Frameworks, where the app's
# `browser-engine` feature looks for them.
#
# Usage:
#   CEF_PATH=<prebuilt CEF dir> ./scripts/browser-engine-dev-bundle.sh [--copy] [<CodeSense.app>]
#
# The app must have been built with the feature, e.g.:
#
#   CEF_PATH=... pnpm tauri:build:unsigned --features browser-engine
#   CEF_PATH=... ./scripts/browser-engine-dev-bundle.sh
#
# With no app path, it takes the one bundle under $CARGO_TARGET_DIR (default src-tauri/../target)
# in debug/bundle/macos.
#
# - The helper (crate codesense-browser-helper, feature `engine`) is built in debug and copied into
#   five helper apps: "CodeSense Helper", and " (GPU)", " (Renderer)", " (Plugin)", " (Alerts)".
# - The framework is linked from $CEF_PATH, so the one shared engine download is never copied. Pass
#   --copy for a bundle that runs anywhere (about 340 MB more).
# - Nothing is signed here unless LOCAL_SIGN_IDENTITY is set: the debug app and helpers keep their
#   ad-hoc linker signatures and no hardened runtime, so the engine loads without library
#   validation. With LOCAL_SIGN_IDENTITY (and --copy), the finished app is signed with that stable
#   identity by scripts/macos-local-sign.sh, so macOS privacy grants survive rebuilds; see
#   docs/macos-local-signing.md. The release bundle (signed, notarised, the engine copied in by
#   Tauri's bundler) comes later.
set -euo pipefail

copy=0
app=""
for arg in "$@"; do
  case "$arg" in
    --copy) copy=1 ;;
    -h|--help) sed -n '3,27p' "$0"; exit 0 ;;
    *) app="$arg" ;;
  esac
done

root="$(cd "$(dirname "$0")/.." && pwd)"
target_dir="${CARGO_TARGET_DIR:-$root/target}"
: "${CEF_PATH:?set CEF_PATH to the prebuilt CEF directory (the one holding Chromium Embedded Framework.framework)}"
framework="$CEF_PATH/Chromium Embedded Framework.framework"
[ -d "$framework" ] || { echo "no engine framework at $framework" >&2; exit 1; }

if [ -z "$app" ]; then
  shopt -s nullglob
  found=("$target_dir"/debug/bundle/macos/*.app)
  [ "${#found[@]}" -eq 1 ] || { echo "expected one app in $target_dir/debug/bundle/macos, found ${#found[@]}; pass its path" >&2; exit 1; }
  app="${found[0]}"
fi
[ -d "$app/Contents/MacOS" ] || { echo "$app is not an app bundle" >&2; exit 1; }
# A linked framework points outside the bundle, so a signature can't seal it: fail before building.
if [ -n "${LOCAL_SIGN_IDENTITY:-}" ] && [ "$copy" -eq 0 ]; then
  echo "LOCAL_SIGN_IDENTITY needs --copy: a linked engine framework can't be signed into the app" >&2
  exit 1
fi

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

# The helper apps CEF starts its subprocesses from; the app names the plain one
# (`browser_subprocess_path`), and CEF finds the others by these suffixes.
helper_app() {
  local name="CodeSense Helper$1" id="ai.codesense.helper$2"
  local dir="$frameworks/$name.app/Contents"
  rm -rf "$frameworks/$name.app"
  mkdir -p "$dir/MacOS"
  cp "$helper_bin" "$dir/MacOS/$name"
  cat > "$dir/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>$id</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSEnvironment</key><dict><key>MallocNanoZone</key><string>0</string></dict>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSUIElement</key><string>1</string>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
</dict>
</plist>
PLIST
}
helper_app "" ""
helper_app " (GPU)" ".gpu"
helper_app " (Renderer)" ".renderer"
helper_app " (Plugin)" ".plugin"
helper_app " (Alerts)" ".alerts"

echo "the browser engine is in $app"
du -sh "$frameworks" 2>/dev/null | sed 's/^/Frameworks: /'

if [ -n "${LOCAL_SIGN_IDENTITY:-}" ]; then
  "$root/scripts/macos-local-sign.sh" "$app"
fi
