#!/usr/bin/env bash
# Creates fake docker, git, curl, flock, df, systemctl, id, swapon and apt-get commands in <dir>/bin, so the
# server scripts can be exercised without Docker, systemd, root or a network. Used by run-tests.sh.
#
# The fakes are driven by files in <dir>:
#   remote-sha                 what `git ls-remote` answers          git-fail          ls-remote fails
#   commits/<sha>/             the repository content of a commit    lock-held         flock fails
#   images                     image references that exist locally   free-mb           free disk space in MB
#   running                    the commit `compose up` started last  free-after-prune  free space after a prune
#   <step>-fail-<sha>          makes that step fail for that commit (config, pull, migrate, up, health, worker)
set -euo pipefail
T="$1"
mkdir -p "$T/bin"

cat >"$T/bin/git" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
case "$1" in
  ls-remote)
    [ -e "$T/git-fail" ] && exit 128
    [ -s "$T/remote-sha" ] || exit 2
    printf '%s\trefs/heads/production\n' "$(cat "$T/remote-sha")"
    ;;
  get-tar-commit-id)
    # codeload names the top directory <repo>-<sha>; the real command reads the id from the archive header.
    top="$(tar -tf - | head -n 1)"
    top="${top%%/*}"
    printf '%s\n' "${top##*-}"
    ;;
  *)
    echo "fake git: unsupported: $*" >&2
    exit 1
    ;;
esac
SH

cat >"$T/bin/curl" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
out=""
url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    --retry | --max-time) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  https://codeload.github.com/acme/repo/tar.gz/*)
    sha="${url##*/}"
    [ -d "$T/commits/$sha" ] || { echo "curl: (22) 404" >&2; exit 22; }
    tmp="$(mktemp -d "$T/.tar.XXXXXX")"
    cp -R "$T/commits/$sha" "$tmp/repo-$sha"
    tar -czf "$out" -C "$tmp" "repo-$sha"
    rm -rf "$tmp"
    ;;
  http://127.0.0.1:8787/readyz)
    run="$(cat "$T/running" 2>/dev/null || true)"
    [ -n "$run" ] && [ ! -e "$T/health-fail-$run" ] || exit 7
    printf '{"status":"ready","build":{"sha":"%s"}}' "$run"
    ;;
  *)
    echo "fake curl: unexpected url: $url" >&2
    exit 1
    ;;
esac
SH

cat >"$T/bin/docker" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
V="${JAA_VERSION:-}"
echo "docker $* [v=$V]" >>"$T/docker.log"
args=" $* "
add_image() { grep -qxF "$1" "$T/images" 2>/dev/null || echo "$1" >>"$T/images"; }
case "$args" in
  " compose version "*) echo "Docker Compose version v2.40.3" ;;
  *" compose "*" config --quiet "*)
    if [ -e "$T/config-fail-$V" ]; then echo "required variable JAA_SITE_ADDRESS is missing a value" >&2; exit 1; fi
    ;;
  *" compose "*" pull --quiet --policy missing "*) ;;
  *" compose "*" up -d --wait "*" postgres "*) ;;
  *" compose "*" run --rm -T cli migrate "*)
    if [ -e "$T/migrate-fail-$V" ]; then echo "migration 0007 failed" >&2; exit 1; fi
    echo "$V" >>"$T/migrated"
    ;;
  *" compose "*" run --rm -T cli seed "*) echo "$V" >>"$T/seeded" ;;
  *" compose "*" up -d --remove-orphans --no-build "*)
    if [ -e "$T/up-fail-$V" ]; then echo "container jaa-api-1 exited (1)" >&2; exit 1; fi
    echo "$V" >"$T/running"
    ;;
  *" compose "*" ps -q "*) for last in "$@"; do :; done; echo "cid-$last" ;;
  *" compose "*" restart caddy "*) echo "$V" >>"$T/caddy-restarts" ;;
  *" compose "*" rm --stop --force fixtures "*) echo "$V" >>"$T/fixtures-removed" ;;
  " inspect -f "*)
    if [ -e "$T/worker-fail-$(cat "$T/running" 2>/dev/null)" ]; then echo "false 4"; else echo "true 0"; fi
    ;;
  " image inspect "*) grep -qxF "$3" "$T/images" 2>/dev/null || exit 1 ;;
  " pull -q "*)
    ref="$3"
    tag="${ref##*:}"
    if [ -e "$T/pull-fail-$tag" ]; then
      n="$(cat "$T/pull-fail-$tag")"
      n=$((n - 1))
      if [ "$n" -le 0 ]; then rm -f "$T/pull-fail-$tag"; else echo "$n" >"$T/pull-fail-$tag"; fi
      echo "manifest unknown" >&2
      exit 1
    fi
    add_image "$ref"
    ;;
  " build "*)
    ref=""
    while [ $# -gt 0 ]; do
      if [ "$1" = "-t" ]; then ref="$2"; fi
      shift
    done
    [ -e "$T/build-fail" ] && exit 1
    add_image "$ref"
    ;;
  " image ls "*) cat "$T/images" 2>/dev/null || true ;;
  " image rm "*)
    grep -vxF "$3" "$T/images" >"$T/images.tmp" || true
    mv "$T/images.tmp" "$T/images"
    ;;
  " image prune "* | " builder prune "*)
    if [ -e "$T/free-after-prune" ]; then cp "$T/free-after-prune" "$T/free-mb"; fi
    ;;
  " ps "*) cat "$T/docker-ps" 2>/dev/null || true ;;
  " --version "*) echo "Docker version 29.1.3 (fake)" ;;
  *)
    echo "fake docker: unsupported: $*" >&2
    exit 1
    ;;
esac
SH

cat >"$T/bin/flock" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
[ -e "$T/lock-held" ] && exit 1
exit 0
SH

cat >"$T/bin/df" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
# Tests state free space in MB; `df -Pk` reports 1024-byte blocks.
mb="$(cat "$T/free-mb" 2>/dev/null || echo 3000)"
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/root 8131584 3072000 %s 60%% /\n' "$((mb * 1024))"
SH

cat >"$T/bin/systemctl" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
echo "systemctl $*" >>"$T/systemctl.log"
SH

cat >"$T/bin/apt-get" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
echo "apt-get $*" >>"$T/apt.log"
SH

cat >"$T/bin/id" <<'SH'
#!/usr/bin/env bash
echo 0
SH

cat >"$T/bin/swapon" <<'SH'
#!/usr/bin/env bash
echo "/swapfile file 1.5G 0B -2"
SH

chmod +x "$T/bin/"*
