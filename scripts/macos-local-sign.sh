#!/bin/bash
# SPDX-License-Identifier: MIT
# Sign a local CodeSense.app with a stable identity, so macOS privacy grants (Full Disk Access,
# Removable Volumes) and file provenance survive rebuilds. See docs/macos-local-signing.md.
#
# Usage:
#   LOCAL_SIGN_IDENTITY="CodeSense Local Dev" ./scripts/macos-local-sign.sh <CodeSense.app>
#
# LOCAL_SIGN_IDENTITY names a code-signing identity in the keychain (default
# "CodeSense Local Dev"). When it isn't there, the app is signed ad hoc instead, with a loud
# warning: an ad-hoc signature changes on every build, so macOS forgets the app's grants.
# LOCAL_SIGN_STRICT=1 makes a missing identity an error instead.
#
# Signs inside out, never with --deep: the libraries in each framework, the frameworks, the
# helper apps, the sidecars in Contents/MacOS, then the app. No hardened runtime, as for any
# local debug build: the browser engine loads without library validation.
set -euo pipefail

app="${1:?usage: macos-local-sign.sh <CodeSense.app>}"
[ -d "$app/Contents/MacOS" ] || { echo "$app is not an app bundle" >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
identity="${LOCAL_SIGN_IDENTITY:-CodeSense Local Dev}"

if [ "$identity" != "-" ] && ! security find-identity -v -p codesigning | grep -qF "\"$identity\""; then
  if [ "${LOCAL_SIGN_STRICT:-0}" = 1 ]; then
    echo "no code-signing identity \"$identity\" in the keychain (see docs/macos-local-signing.md)" >&2
    exit 1
  fi
  cat >&2 <<WARN
************************************************************************
WARNING: no code-signing identity "$identity" in the keychain.
Signing AD HOC instead. An ad-hoc signature changes on every build, so
macOS treats this build as a new app: Full Disk Access, Removable Volumes
and other privacy grants given to earlier builds will NOT apply to it.
Create the identity once: docs/macos-local-signing.md
************************************************************************
WARN
  identity="-"
fi

sign() { codesign --force --sign "$identity" "$@"; }

# A framework linked from outside the bundle can't be sealed into it.
for link in "$app"/Contents/Frameworks/*; do
  if [ -L "$link" ]; then
    echo "$link is a symlink; copy it into the app first (browser-engine-dev-bundle.sh --copy)" >&2
    exit 1
  fi
done

shopt -s nullglob
for framework in "$app"/Contents/Frameworks/*.framework; do
  for lib in "$framework"/Libraries/*.dylib "$framework"/Versions/*/Libraries/*.dylib; do
    sign "$lib"
  done
  sign "$framework"
done
for helper in "$app"/Contents/Frameworks/*.app; do
  sign "$helper"
done

main="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Contents/Info.plist")"
for exe in "$app"/Contents/MacOS/*; do
  [ -f "$exe" ] && [ "$(basename "$exe")" != "$main" ] || continue
  case "$(basename "$exe")" in
    # The terminal emulator's runtime compiles JavaScript, so it keeps its JIT entitlement.
    codesense-emulator*) sign --entitlements "$root/src-tauri/emulator.entitlements.plist" "$exe" ;;
    *) sign "$exe" ;;
  esac
done
sign "$app"

codesign --verify --strict --deep "$app"
echo "signed $app as ${identity/#-/ad hoc}"
# A stable identity's requirement names the certificate; an ad-hoc one names this build's hash.
codesign --display -r- "$app" 2>&1 | sed -n 's/^#* *designated => /designated requirement: /p'
