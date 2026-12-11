# Signing local macOS builds

A local build of CodeSense is signed **ad hoc** unless you give it a real identity. Ad-hoc signing
is fine for a single build, but it doesn't survive a rebuild. This page explains why, and sets up
a stable self-signed identity, once, so every local build keeps the permissions you gave the last
one.

Release builds are separate: they are signed with a Developer ID and notarised, and nothing here
changes them.

## Why ad-hoc signing loses permissions

macOS records privacy permissions against an app's **designated requirement**: the rule its code
signature says identifies it. That covers Full Disk Access, Files and Folders, Removable Volumes,
Accessibility, and the provenance it tracks for files the app writes.

- An **ad-hoc** signature (`codesign --sign -`) has no certificate, so its designated requirement
  is the build's own hash:

  ```text
  designated => cdhash H"8f1c…"
  ```

  Every rebuild has a new hash. To macOS, each build is a different app, and the permissions you
  granted the previous build don't apply to it.
- A signature from a **certificate** has a designated requirement that names the app's identifier
  and the certificate:

  ```text
  designated => identifier "ai.codesense" and certificate leaf = H"3b9e…"
  ```

  This stays the same from one build to the next, so permissions carry over.

**Symptom.** After installing a new local build, something that worked stops with
`Operation not permitted`, for example reading an external drive or a folder you granted access
to. The grant still shows in System Settings, but it belongs to the old build.

## Create the identity, once

This makes a self-signed code-signing certificate in your login keychain. The examples call it
`CodeSense Local Dev`; any name works, as long as you use the same one when signing. Keychain
Access will ask for your login password: that is expected.

**Option A: Keychain Access.**

1. Open Keychain Access, then **Keychain Access → Certificate Assistant → Create a Certificate…**
2. Name: `CodeSense Local Dev`. Identity Type: **Self-Signed Root**. Certificate Type:
   **Code Signing**.
3. Create it, then open the new certificate, expand **Trust**, and set **Code Signing** to
   **Always Trust**.

**Option B: the command line.** Work in a private temporary directory, and delete the key files
when you're done.

```sh
cd "$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -subj "/CN=CodeSense Local Dev" \
  -addext "basicConstraints=critical,CA:false" \
  -addext "keyUsage=critical,digitalSignature" \
  -addext "extendedKeyUsage=critical,codeSigning" \
  -keyout dev.key -out dev.crt
# -legacy: macOS can't import the newer PKCS#12 encryption that OpenSSL 3+ uses by default
# ("MAC verification failed during PKCS12 import").
openssl pkcs12 -export -legacy -inkey dev.key -in dev.crt \
  -name "CodeSense Local Dev" -out dev.p12 -passout pass:example-temporary-password
security import dev.p12 -k ~/Library/Keychains/login.keychain-db \
  -P example-temporary-password -T /usr/bin/codesign
# Trust it for code signing. codesign won't use an untrusted identity ("no identity found").
security add-trusted-cert -r trustRoot -p codeSign \
  -k ~/Library/Keychains/login.keychain-db dev.crt
rm -f dev.key dev.p12 dev.crt
```

**Check it.** The identity should be listed as valid:

```sh
security find-identity -v -p codesigning
#   1) 0123456789ABCDEF0123456789ABCDEF01234567 "CodeSense Local Dev"
```

## Sign a local build

`scripts/macos-local-sign.sh` signs a built `CodeSense.app` with the identity named by
`LOCAL_SIGN_IDENTITY`, which defaults to `CodeSense Local Dev`:

```sh
LOCAL_SIGN_IDENTITY="CodeSense Local Dev" ./scripts/macos-local-sign.sh path/to/CodeSense.app
```

For a build with the Browser tab's engine, let the engine bundler call it. The engine framework
has to be copied into the app (`--copy`): a linked framework points outside the bundle, so a
signature can't seal it.

```sh
CEF_PATH=... pnpm tauri:build:unsigned --features browser-engine
CEF_PATH=... LOCAL_SIGN_IDENTITY="CodeSense Local Dev" \
  ./scripts/browser-engine-dev-bundle.sh --copy
```

The script signs from the inside out, never with `--deep`, which signs nested code wrongly. The
order is:

1. the libraries inside each framework, then each framework;
2. the browser engine's helper apps in `Contents/Frameworks`;
3. the sidecars in `Contents/MacOS` (the terminal emulator keeps its JIT entitlement from
   `src-tauri/emulator.entitlements.plist`);
4. the app itself.

It uses no hardened runtime, like any local debug build, so the browser engine loads without
library validation.

**If the identity is missing**, the script prints a large warning and signs ad hoc, so the build
still runs but won't keep its permissions. Set `LOCAL_SIGN_STRICT=1` to make a missing identity an
error instead.

**Don't change a signed app afterwards.** Copying it with `ditto` keeps the signature. Adding or
replacing a file inside it breaks the signature: sign it again.

## Check that it worked

```sh
codesign --verify --strict --deep path/to/CodeSense.app   # no output means valid
codesign --display -r- path/to/CodeSense.app
#   designated => identifier "ai.codesense" and certificate leaf = H"…"
```

If the designated requirement says `cdhash`, the app was signed ad hoc. Build twice: with a stable
identity, the designated requirement is identical both times.

## Moving from ad-hoc builds

Grant permissions once more, to the first build signed with the stable identity:

1. Open the build, and give it the access it needs in **System Settings → Privacy & Security**:
   Full Disk Access, or Files and Folders and Removable Volumes.
2. Later builds signed with the same identity keep these grants.

The old ad-hoc builds' entries stay in the list and can be removed there. To clear all of
CodeSense's grants and start fresh, run `tccutil reset All ai.codesense`. This removes every grant
for that bundle id, so grant them again afterwards.
