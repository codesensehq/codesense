// SPDX-License-Identifier: MIT
//! The app says why websites may use the Mac's devices.
//!
//! The Browser is an embedded Chromium in every build (D88). When a website asks for Bluetooth
//! (a security key, a passkey on a phone), the camera, the microphone or the location, the engine
//! asks macOS, and macOS ends the app at once (`__TCC_CRASHING_DUE_TO_PRIVACY_VIOLATION__`) unless
//! the app's Info.plist says why, in that key. This guard fails while any of them is missing or
//! empty in `src-tauri/Info.plist`, which Tauri merges into every build's bundle.
//!
//! Std-only, like the other guards: point `CODESENSE_GUARD_ROOT` at another `src-tauri` to run it
//! on that tree.

use codesense_guards::guard_support::app_root;
use std::fs;

/// Every usage key an embedded Chromium can make macOS check.
const REQUIRED: &[&str] = &[
    "NSBluetoothAlwaysUsageDescription",
    "NSBluetoothPeripheralUsageDescription",
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSLocationUsageDescription",
    "NSLocationWhenInUseUsageDescription",
];

/// The string value of `key` in a plist's top-level dict, if it has one.
fn string_of(plist: &str, key: &str) -> Option<String> {
    let at = plist.find(&format!("<key>{key}</key>"))?;
    let rest = &plist[at..];
    let open = rest.find("<string>")? + "<string>".len();
    let close = rest.find("</string>")?;
    // The next element after the key must be its string, not another key's.
    if rest[..open].matches("<key>").count() != 1 {
        return None;
    }
    Some(rest[open..close].trim().to_string())
}

#[test]
fn every_device_a_website_may_ask_for_has_its_reason() {
    let plist = fs::read_to_string(app_root().join("Info.plist")).expect("read src-tauri/Info.plist");
    let missing: Vec<&str> = REQUIRED
        .iter()
        .copied()
        .filter(|key| string_of(&plist, key).is_none_or(|text| text.is_empty()))
        .collect();
    assert!(
        missing.is_empty(),
        "macOS ends the app when a website in the Browser asks for one of these without its reason \
         in src-tauri/Info.plist: {missing:?}"
    );
}

#[test]
fn a_key_without_its_string_does_not_count() {
    assert_eq!(string_of("<key>A</key><string>why</string>", "A").as_deref(), Some("why"));
    assert_eq!(string_of("<key>A</key><true/><key>B</key><string>x</string>", "A"), None);
    assert_eq!(string_of("<key>B</key><string>x</string>", "A"), None);
}
