#!/usr/bin/env bash
# deploy/server/publish-extension.sh - publish a built extension ZIP on the website's download link.
#
#   sudo bash publish-extension.sh <path to the extension zip>
#
# Installs the file as $JAA_ROOT/downloads/job-application-assistant.zip (served by caddy at
# /download/job-application-assistant.zip) and writes job-application-assistant.zip.sha256 beside it.
# Both files are replaced atomically (written under a hidden name, then renamed), so a download that is
# running while you publish gets either the old or the new file, never a mix.
#
# Checks before anything is replaced: the file is a ZIP, every entry name is a plain relative path, and
# manifest.json sits at the root of the archive (the layout `Load unpacked` needs after unzipping) and is a
# Manifest V3 file.
#
# From a workstation, for example:
#   scp apps/extension/release/job-application-assistant-production-0.1.0.zip <server>:/tmp/jaa.zip
#   ssh <server> 'sudo bash /opt/jaa/releases/$(cat /opt/jaa/state/deployed-sha)/server/publish-extension.sh /tmp/jaa.zip'
#
# Environment: JAA_ROOT (default /opt/jaa), JAA_MAX_ZIP_MB (default 50).
# Exit codes: 0 published | 64 usage | 65 the file is not a valid extension ZIP | 1 anything else.
set -Eeuo pipefail

NAME="job-application-assistant.zip"
# Temporary files, removed on exit (global: the EXIT trap runs after main has returned).
TMP_ZIP=""
TMP_SUM=""

die() {
  echo "publish-extension: $1" >&2
  exit "${2:-1}"
}

# Prints the archive's entry names, one per line. python3 is part of Ubuntu server; unzip is the fallback.
list_entries() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -I -c '
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    bad = z.testzip()
    if bad is not None:
        sys.exit("corrupt entry: " + bad)
    for name in z.namelist():
        print(name)
' "$1"
  elif command -v unzip >/dev/null 2>&1; then
    unzip -tqq "$1" >/dev/null && unzip -Z1 "$1"
  else
    die "neither python3 nor unzip is installed - cannot check the archive"
  fi
}

# Prints the root manifest.json of the archive.
read_manifest() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -I -c '
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
    sys.stdout.write(z.read("manifest.json").decode("utf-8"))
' "$1"
  else
    unzip -p "$1" manifest.json
  fi
}

main() {
  local zip="${1:-}" root dir entries manifest version size_kb max_kb sum
  if [ -z "$zip" ] || [ $# -ne 1 ]; then
    echo "usage: publish-extension.sh <path to the extension zip>" >&2
    exit 64
  fi
  root="${JAA_ROOT:-/opt/jaa}"
  dir="$root/downloads"
  max_kb=$((${JAA_MAX_ZIP_MB:-50} * 1024))

  [ -f "$zip" ] || die "$zip is not a file" 64
  size_kb="$(du -k "$zip" | awk '{print $1}')"
  [ "${size_kb:-0}" -gt 0 ] || die "$zip is empty" 65
  [ "$size_kb" -le "$max_kb" ] || die "$zip is larger than ${JAA_MAX_ZIP_MB:-50} MB" 65
  # Local file header signature "PK\003\004".
  [ "$(head -c 4 "$zip" | od -An -tx1 | tr -d ' \n')" = "504b0304" ] || die "$zip is not a ZIP file" 65

  entries="$(list_entries "$zip")" || die "$zip could not be read as a ZIP archive" 65
  if printf '%s\n' "$entries" | grep -Eq '(^/|^\.\./|/\.\./|^\.\.$|\\)'; then
    die "$zip contains an absolute path or '..' in an entry name" 65
  fi
  printf '%s\n' "$entries" | grep -qx 'manifest.json' ||
    die "$zip has no manifest.json at its root (zip the CONTENT of the extension directory, not the directory)" 65
  manifest="$(read_manifest "$zip")" || die "manifest.json could not be read" 65
  printf '%s' "$manifest" | grep -Eq '"manifest_version"[[:space:]]*:[[:space:]]*3' ||
    die "manifest.json is not a Manifest V3 file" 65
  version="$(printf '%s' "$manifest" | sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"

  mkdir -p "$dir"
  chmod 755 "$dir"
  TMP_ZIP="$dir/.$NAME.$$.tmp"
  TMP_SUM="$dir/.$NAME.sha256.$$.tmp"
  trap 'rm -f "$TMP_ZIP" "$TMP_SUM"' EXIT
  cp "$zip" "$TMP_ZIP"
  chmod 644 "$TMP_ZIP"
  sum="$(sha256sum "$TMP_ZIP" | awk '{print $1}')"
  printf '%s  %s\n' "$sum" "$NAME" >"$TMP_SUM"
  chmod 644 "$TMP_SUM"
  mv -f "$TMP_ZIP" "$dir/$NAME"
  mv -f "$TMP_SUM" "$dir/$NAME.sha256"

  echo "published $dir/$NAME (version ${version:-unknown}, ${size_kb} KB)"
  echo "sha256 $sum"
  echo "served at https://<site-address>/download/$NAME"
}

main "$@"
