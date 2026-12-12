#!/bin/bash
# SPDX-License-Identifier: MIT
# The five helper apps CEF starts its subprocesses from, laid out around one helper executable.
# Sourced by scripts/stage-cef-helpers.sh (the bundle) and scripts/browser-engine-dev-bundle.sh.
#
# cef_helper_apps <helper executable> <dir>: writes "<dir>/CodeSense Helper.app" and the " (GPU)",
# " (Renderer)", " (Plugin)" and " (Alerts)" ones, replacing any already there. The app names the
# plain one (`browser_subprocess_path`); CEF finds the others by these suffixes.

CEF_HELPER_SUFFIXES=("" " (GPU)" " (Renderer)" " (Plugin)" " (Alerts)")

cef_helper_apps() {
  local helper_bin="$1" dir="$2" suffix name id contents
  for suffix in "${CEF_HELPER_SUFFIXES[@]}"; do
    name="CodeSense Helper$suffix"
    id="ai.codesense.helper"
    [[ -z "$suffix" ]] || id+=".$(cef_helper_role "$suffix")"
    contents="$dir/$name.app/Contents"
    rm -rf "${dir:?}/$name.app"
    mkdir -p "$contents/MacOS"
    cp "$helper_bin" "$contents/MacOS/$name"
    cat > "$contents/Info.plist" <<PLIST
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
  done
}

# A helper's role, named from its suffix: "" -> helper, " (GPU)" -> gpu. Its bundle id ends in it
# and its entitlements file is named for it.
cef_helper_role() {
  local s="${1# (}"
  s="${s%)}"
  printf '%s' "${s:-helper}" | tr '[:upper:]' '[:lower:]'
}
