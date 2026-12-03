#!/bin/bash
# SPDX-License-Identifier: MIT
# Fetch one pinned third-party binary that the app bundle ships.
# Downloads the pin's release asset over HTTPS with no login, checks its SHA-256 against the pin
# before using it, takes the pinned member out of an archive asset, and installs it at <dest>.
#
# Usage: scripts/fetch-pinned.sh <pin> <dest> [--dry-run | [--if-missing] [--from <file>]]
#   --dry-run      print the URL it would fetch and exit
#   --if-missing   fetch when <dest> is missing, or is an archive member not stamped with this
#                  pin. A present raw binary is kept: silently when its SHA-256 matches the pin,
#                  with a warning naming both hashes when it doesn't.
#                  An archive pin's hash is the archive's, not its member's, so an install writes
#                  the pin's sha256 to a stamp beside the member (<dest dir>/.<name>.pin-sha256).
#                  A present member whose stamp matches is kept. One with another pin's stamp
#                  is fetched again, and the run exits 1 if that download fails. One with no
#                  stamp (installed before stamps) gets one quick download attempt, and is kept
#                  with a warning, still unstamped, if it fails. It exits 1 when <dest> exists
#                  but isn't a regular file, or can't be hashed. After a failed download it also
#                  names scripts/fetch-bundled.sh.
#   --from <file>  use a local file instead of downloading (tests); the SHA-256 check still applies
# A relative <pin> or <dest> is relative to the repository root, so it runs from any directory.
# scripts/fetch-bundled.sh picks the pins for this host; call that rather than this.
#
# A pin is key=value lines: version, asset, platform, sha256, repo and tag (v<version>), plus
# archive (tar.gz or zip) and member (the file to take from it) when the asset is an archive.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"

usage() {
  printf 'Usage: %s <pin> <dest> [--dry-run | [--if-missing] [--from <file>]]\n' "$0" >&2
  exit 2
}

(( $# >= 2 )) || usage
pin=$1 dest=$2
shift 2
dry_run=0 if_missing=0 from=''
if [[ "$#:${1:-}" == 1:--dry-run ]]; then
  dry_run=1
  shift
fi
while (( $# )); do
  case "$1" in
    --if-missing) (( ! if_missing )) || usage; if_missing=1; shift ;;
    --from) [[ $# -ge 2 && -z "$from" ]] || usage; from=$2; shift 2 ;;
    *) usage ;;
  esac
done
[[ "$pin" == /* ]] || pin="$root/$pin"
[[ "$dest" == /* ]] || dest="$root/$dest"

read_pin() {
  version='' asset='' platform='' sha256='' repo='' tag='' archive='' member=''
  while IFS='=' read -r key value; do
    case "$key" in
      ''|'#'*) continue ;;
      version|asset|platform|sha256|repo|tag|archive|member) printf -v "$key" '%s' "$value" ;;
      *) printf 'Unknown pin key in %s: %s\n' "$1" "$key" >&2; exit 1 ;;
    esac
  done < "$1"
}
# The git-ai repository is named in one place, its committed pin.
read_pin "$root/src-tauri/pins/git-ai-macos-arm64.pin"
git_ai_repo=$repo
read_pin "$pin"
invalid() {
  printf 'Invalid pin %s: %s\n' "$pin" "$1" >&2
  exit 1
}
[[ -n "$version" && -n "$asset" ]] || invalid 'version and asset are required'
case "$platform" in
  macos-arm64|linux-x86_64|linux-aarch64|windows-x86_64|windows-arm64) ;;
  *) invalid "unknown platform '$platform'" ;;
esac
[[ -n "$repo" && ( "$repo" == starship/starship || "$repo" == "$git_ai_repo" ) ]] || invalid "unknown repo '$repo'"
[[ "$tag" == "v$version" ]] || invalid "tag must be v$version"
[[ "$sha256" =~ ^[0-9a-f]{64}$ ]] || invalid 'sha256 must be 64 lowercase hex digits'
[[ -z "$archive$member" || ( -n "$archive" && -n "$member" ) ]] || invalid 'archive and member go together'
case "$archive" in
  ''|tar.gz|zip) ;;
  *) invalid "unknown archive '$archive'" ;;
esac
# A plain relative path: no wildcards for unzip, nothing outside the extraction directory.
if [[ -n "$member" && ( ! "$member" =~ ^[A-Za-z0-9._/-]+$ || "$member" == /* || "/$member/" == */../* ) ]]; then
  invalid "member '$member' must be a relative path"
fi

# sha256sum where it exists (coreutils on Linux), else shasum, which every macOS has. Run in a
# command substitution, where set -e doesn't reach, so every failure returns explicitly.
sha256_of() {
  local sum
  if command -v sha256sum >/dev/null; then
    sum="$(sha256sum "$1")" || return 1
  elif command -v shasum >/dev/null; then
    sum="$(shasum -a 256 "$1")" || return 1
  else
    printf '%s: neither sha256sum nor shasum is installed, so it cannot be checked\n' "$name" >&2
    return 1
  fi
  printf '%s\n' "${sum%% *}"
}

url="https://github.com/$repo/releases/download/$tag/$asset"
if (( dry_run )); then
  printf '%s\n' "$url"
  exit 0
fi

name="${dest##*/}"
# The pin's sha256 when the member was installed, for an archive pin only.
stamp="${dest%/*}/.$name.pin-sha256"
# Why a present archive member is fetched again under --if-missing, or empty.
replacing=''
no_stamp='it has no pin stamp'
if (( if_missing )) && [[ -e "$dest" || -L "$dest" ]]; then
  if [[ ! -f "$dest" ]]; then
    printf '%s at %s is not a regular file\n' "$name" "${dest#"$root"/}" >&2
    exit 1
  fi
  if [[ -n "$archive" ]]; then
    if [[ ! -f "$stamp" ]]; then
      replacing=$no_stamp
    elif [[ "$(<"$stamp")" != "$sha256" ]]; then
      replacing='its pin stamp names another SHA-256'
    else
      exit 0
    fi
  else
    # Kept either way: a raw binary that isn't the pinned one may be a local build kept on
    # purpose, or one from before a pin bump. A bundle fetches without --if-missing.
    actual="$(sha256_of "$dest")" || exit 1
    if [[ "$actual" != "$sha256" ]]; then
      printf 'warning: %s at %s does not match its pin (SHA-256 expected %s, got %s); building with it anyway. Run scripts/fetch-bundled.sh to replace it with the pinned one.\n' \
        "$name" "${dest#"$root"/}" "$sha256" "$actual" >&2
    fi
    exit 0
  fi
fi
staged="${dest%/*}/.$name.tmp.$$"
stamp_staged="$stamp.tmp.$$"
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch" "$staged" "$stamp_staged"' EXIT
status=0
if [[ -n "$from" ]]; then
  cp "$from" "$scratch/$asset" || status=$?
else
  # -q ignores ~/.curlrc, and no Authorization header is ever sent, so no credential follows the
  # CDN redirect. Transient failures are retried (scripts/lib/download-retry.sh).
  # shellcheck source-path=SCRIPTDIR source=lib/download-retry.sh
  . "$root/scripts/lib/download-retry.sh"
  curl_args=(--proto '=https' --proto-redir '=https' --tlsv1.2)
  if [[ "$replacing" == "$no_stamp" ]]; then
    # One quick attempt, no retries: every member installed before stamps has none, and an
    # offline build mustn't wait out the retry budget on every run until it gets one.
    DOWNLOAD_RETRY_DELAYS=' ' download_with_retry "$scratch/$asset" "$url" "${curl_args[@]}" --connect-timeout 10 || status=$?
  else
    download_with_retry "$scratch/$asset" "$url" "${curl_args[@]}" || status=$?
  fi
  if (( status != 0 )); then
    printf '%s download failed (curl exit %s, HTTP %s): %s\n' "$name" "$status" "${DOWNLOAD_HTTP_CODE:-none}" "$url" >&2
  fi
fi
if (( status != 0 )); then
  # A member from before stamps is most likely the pinned one: an offline build keeps working
  # with it, is told it may be stale, and tries again next run. One stamped for another pin is
  # known stale, so the build stops.
  if [[ "$replacing" == "$no_stamp" ]]; then
    printf 'warning: %s at %s may be stale (%s, pin %s %s) and fetching it again failed; building with it anyway. Run scripts/fetch-bundled.sh once the download can succeed.\n' \
      "$name" "${dest#"$root"/}" "$replacing" "${pin#"$root"/}" "$version" >&2
    exit 0
  elif [[ -n "$replacing" ]]; then
    printf '%s at %s is stale (%s, pin %s %s) and fetching the pinned one failed. Run scripts/fetch-bundled.sh once the download can succeed.\n' \
      "$name" "${dest#"$root"/}" "$replacing" "${pin#"$root"/}" "$version" >&2
    exit 1
  fi
  if (( if_missing )) && [[ -z "$from" ]]; then
    printf 'The app bundle needs %s; run scripts/fetch-bundled.sh once the download can succeed.\n' "${dest#"$root"/}" >&2
  fi
  exit 1
fi
actual="$(sha256_of "$scratch/$asset")" || exit 1
if [[ "$actual" != "$sha256" ]]; then
  printf '%s SHA-256 mismatch: expected %s, got %s\n' "$name" "$sha256" "$actual" >&2
  exit 1
fi

source_file="$scratch/$asset"
if [[ -n "$archive" ]]; then
  mkdir "$scratch/extract"
  case "$archive" in
    tar.gz) tar -xzf "$scratch/$asset" -C "$scratch/extract" -- "$member" ;;
    zip) unzip -q "$scratch/$asset" "$member" -d "$scratch/extract" ;;
  esac
  source_file="$scratch/extract/$member"
  if [[ -L "$source_file" || ! -f "$source_file" ]]; then
    printf '%s: %s in %s is not a regular file\n' "$name" "$member" "$asset" >&2
    exit 1
  fi
fi

mkdir -p "${dest%/*}"
# Copy beside the target, then rename, so an interrupted copy never leaves a partial binary in place.
install -m 755 "$source_file" "$staged"
mv -f "$staged" "$dest"
# Written after the member, so a crash between the two leaves no stamp and the next
# --if-missing run fetches the member again.
if [[ -n "$archive" ]]; then
  printf '%s\n' "$sha256" >"$stamp_staged"
  mv -f "$stamp_staged" "$stamp"
fi
if [[ -n "$replacing" ]]; then
  printf 'Replaced %s at %s (%s, pin %s %s)\n' "$name" "${dest#"$root"/}" "$replacing" "${pin#"$root"/}" "$version"
fi
printf 'Bundled %s %s verified at %s\n' "$name" "$version" "${dest#"$root"/}"
