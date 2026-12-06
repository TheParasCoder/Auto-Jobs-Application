#!/usr/bin/env bash
# deploy/server/bootstrap.sh - prepare one Ubuntu server for pull-based deployment. Idempotent: run it
# again at any time (also to update the installed deploy scripts and systemd units).
#
#   git clone --depth 1 https://github.com/<owner>/<repo> /tmp/jaa-src
#   sudo bash /tmp/jaa-src/deploy/server/bootstrap.sh \
#     --site-address <ip-with-dashes>.sslip.io \
#     --repo-url https://github.com/<owner>/<repo> \
#     --extension-ids <id of the staging extension build>
#
# Options (each also as an environment variable):
#   --site-address <host>   JAA_SITE_ADDRESS    what Caddy serves; required the first time
#   --repo-url <url>        JAA_REPO_URL        public repository URL; required the first time
#   --ref <branch>          JAA_DEPLOY_REF      branch to follow (default: production)
#   --image <repository>    JAA_IMAGE           image without a tag (default: ghcr.io/<owner>/<repo>/app)
#   --env <name>            JAA_ENV             staging (default) | production
#   --mode <mode>           JAA_DEPLOY_MODE     pull (default) | build | auto
#   --extension-ids <ids>   JAA_EXTENSION_IDS   comma-separated Chrome extension ids allowed to call the API
#   --no-start                                  install everything but do not enable the timers
#
# What it does:
#   1. installs missing tools (git, curl, openssl, flock, ...), adds swap when the machine has none
#   2. installs Docker from Ubuntu's packages - skipped entirely when Docker is already there
#   3. creates /opt/jaa and its data directories
#   4. writes /opt/jaa/.env with fresh random secrets and /opt/jaa/deploy.env - NEVER overwrites either
#   5. installs /opt/jaa/bin/{jaa-deploy,jaa-backup,jaa-compose} and the systemd units, enables the timers
#
# Secrets are never printed: the script tells you where they are.
set -Eeuo pipefail

say() {
  printf 'bootstrap: %s\n' "$*"
}

die() {
  printf 'bootstrap: ERROR %s\n' "$*" >&2
  exit 1
}

have() {
  command -v "$1" >/dev/null 2>&1
}

random_hex() {
  openssl rand -hex "$1"
}

# set_kv <file> <KEY> <value>: replace the first `KEY=` or `#KEY=` line, or append the key.
set_kv() {
  local file="$1" key="$2" value="$3"
  awk -v k="$key" -v v="$value" '
    !done && (index($0, k "=") == 1 || index($0, "#" k "=") == 1) { print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }
  ' "$file" >"$file.tmp" && cat "$file.tmp" >"$file" && rm -f "$file.tmp"
}

# drop_key <file> <KEY>: remove every `KEY=` line.
drop_key() {
  local file="$1" key="$2"
  awk -v k="$key" 'index($0, k "=") != 1 { print }' "$file" >"$file.tmp" && cat "$file.tmp" >"$file" && rm -f "$file.tmp"
}

install_tools() {
  local missing="" tool
  for tool in git curl openssl flock tar gzip cmp timeout awk sed; do
    if ! have "$tool"; then missing="$missing $tool"; fi
  done
  if [ -z "$missing" ]; then return 0; fi
  say "installing missing tools:$missing"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y git curl ca-certificates openssl util-linux tar gzip diffutils coreutils gawk sed
}

# 908 MB of RAM is not enough for the stack plus a deploy without swap. Existing swap is left alone.
ensure_swap() {
  if [ -n "$(swapon --show --noheadings 2>/dev/null || true)" ]; then
    say "swap is already active - left as it is"
    return 0
  fi
  local swapfile="$SYSROOT/swapfile"
  say "creating a 1.5 GB swap file"
  if ! fallocate -l 1536M "$swapfile" 2>/dev/null; then
    dd if=/dev/zero of="$swapfile" bs=1M count=1536
  fi
  chmod 600 "$swapfile"
  mkswap "$swapfile" >/dev/null
  swapon "$swapfile"
  if ! grep -q '^/swapfile ' "$SYSROOT/etc/fstab" 2>/dev/null; then
    printf '/swapfile none swap sw 0 0\n' >>"$SYSROOT/etc/fstab"
  fi
  if [ ! -f "$SYSROOT/etc/sysctl.d/90-jaa.conf" ]; then
    mkdir -p "$SYSROOT/etc/sysctl.d"
    printf '# Swap is a safety net against the OOM killer, not working memory.\nvm.swappiness = 20\n' \
      >"$SYSROOT/etc/sysctl.d/90-jaa.conf"
    sysctl --system >/dev/null
  fi
}

# The journal's default cap is 10 percent of the file system: too much on an 8 GB disk.
limit_journal() {
  local file="$SYSROOT/etc/systemd/journald.conf.d/90-jaa.conf"
  if [ -f "$file" ]; then return 0; fi
  mkdir -p "$SYSROOT/etc/systemd/journald.conf.d"
  printf '[Journal]\nSystemMaxUse=200M\nMaxRetentionSec=1month\n' >"$file"
  systemctl restart systemd-journald || true
}

ensure_docker() {
  if have docker && docker compose version >/dev/null 2>&1; then
    say "Docker is already installed ($(docker --version 2>/dev/null || echo unknown version)) - left as it is"
    return 0
  fi
  say "installing Docker Engine, Compose and Buildx from Ubuntu's packages"
  # daemon.json BEFORE the first start: log settings only apply to containers created afterwards.
  if [ ! -f "$SYSROOT/etc/docker/daemon.json" ]; then
    mkdir -p "$SYSROOT/etc/docker"
    cat >"$SYSROOT/etc/docker/daemon.json" <<'JSON'
{
  "log-driver": "local",
  "log-opts": { "max-size": "10m", "max-file": "3" },
  "live-restore": true,
  "features": { "containerd-snapshotter": false }
}
JSON
  fi
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y docker.io docker-compose-v2 docker-buildx
  systemctl enable --now docker
}

create_directories() {
  # Existing directories (and whatever the containers made of their data directories) are left as they are.
  mkdir -p "$JAA_ROOT/bin" "$JAA_ROOT/state" "$JAA_ROOT/releases" "$JAA_ROOT/config" \
    "$JAA_ROOT/caddy/data" "$JAA_ROOT/caddy/config" "$JAA_ROOT/caddy/etc" \
    "$JAA_ROOT/data/postgres" "$JAA_ROOT/data/objects" "$JAA_ROOT/backups"
  chmod 700 "$JAA_ROOT/backups"
}

write_env_file() {
  local file="$JAA_ROOT/.env" origin=""
  if [ -f "$file" ]; then
    say "$file exists - kept unchanged (edit it by hand, then: sudo $JAA_ROOT/bin/jaa-deploy --reapply)"
    return 0
  fi
  [ -n "$SITE_ADDRESS" ] || die "--site-address is required to create $file"
  case "$APP_ENVIRONMENT" in
    staging | production) ;;
    *) die "--env must be staging or production" ;;
  esac
  case "$SITE_ADDRESS" in
    :* | http://*) say "WARNING $SITE_ADDRESS is plain HTTP: set PUBLIC_API_ORIGIN in $file yourself" ;;
    https://*) origin="${SITE_ADDRESS%/}" ;;
    *) origin="https://$SITE_ADDRESS" ;;
  esac
  (
    umask 077
    cp "$DEPLOY_DIR/env.example" "$file"
    set_kv "$file" APP_ENV "$APP_ENVIRONMENT"
    set_kv "$file" JAA_SITE_ADDRESS "$SITE_ADDRESS"
    set_kv "$file" PUBLIC_API_ORIGIN "$origin"
    set_kv "$file" ALLOWED_EXTENSION_IDS "$EXTENSION_IDS"
    # Hex only: safe inside a connection URL and in a KEY=value file.
    set_kv "$file" POSTGRES_PASSWORD "$(random_hex 24)"
    set_kv "$file" S3_ACCESS_KEY_ID "jaa$(random_hex 8)"
    set_kv "$file" S3_SECRET_ACCESS_KEY "$(random_hex 32)"
    if [ "$APP_ENVIRONMENT" = "staging" ]; then
      set_kv "$file" AUTH_DEV_ACCESS_CODE "$(random_hex 12)"
      set_kv "$file" SAMPLE_EMPLOYER_API_KEY "$(random_hex 24)"
    else
      drop_key "$file" AUTH_DEV_ENABLED
      drop_key "$file" AUTH_DEV_ACCESS_CODE
      drop_key "$file" FIXTURES_BASE_URL
      drop_key "$file" SAMPLE_EMPLOYER_API_KEY
    fi
  )
  chmod 600 "$file"
  say "created $file (mode 0600) with fresh random secrets"
}

write_deploy_env() {
  local file="$JAA_ROOT/deploy.env" image="$IMAGE" slug
  if [ -f "$file" ]; then
    say "$file exists - kept unchanged"
    return 0
  fi
  [ -n "$REPO_URL" ] || die "--repo-url is required to create $file"
  if [ -z "$image" ]; then
    case "$REPO_URL" in
      https://github.com/*)
        slug="${REPO_URL#https://github.com/}"
        slug="${slug%/}"
        slug="${slug%.git}"
        image="ghcr.io/$(printf '%s' "$slug" | tr '[:upper:]' '[:lower:]')/app"
        ;;
      *) die "--image is required for a repository that is not on github.com" ;;
    esac
  fi
  cp "$DEPLOY_DIR/deploy.env.example" "$file"
  set_kv "$file" JAA_REPO_URL "$REPO_URL"
  set_kv "$file" JAA_DEPLOY_REF "$DEPLOY_REF"
  set_kv "$file" JAA_IMAGE "$image"
  set_kv "$file" JAA_DEPLOY_MODE "$DEPLOY_MODE"
  chmod 644 "$file"
  say "created $file"
}

install_scripts_and_units() {
  install -m 0755 "$HERE/jaa-deploy.sh" "$JAA_ROOT/bin/jaa-deploy"
  install -m 0755 "$HERE/jaa-backup.sh" "$JAA_ROOT/bin/jaa-backup"
  install -m 0755 "$HERE/jaa-compose.sh" "$JAA_ROOT/bin/jaa-compose"
  mkdir -p "$SYSROOT/etc/systemd/system"
  install -m 0644 "$HERE/systemd/jaa-deploy.service" "$HERE/systemd/jaa-deploy.timer" \
    "$HERE/systemd/jaa-backup.service" "$HERE/systemd/jaa-backup.timer" "$SYSROOT/etc/systemd/system/"
  systemctl daemon-reload
  if [ "$START" = 1 ]; then
    systemctl enable --now jaa-deploy.timer jaa-backup.timer
    say "timers enabled: jaa-deploy (every minute), jaa-backup (nightly)"
  else
    say "timers installed but not enabled (--no-start): sudo systemctl enable --now jaa-deploy.timer jaa-backup.timer"
  fi
}

warn_about_port_conflicts() {
  local other
  other="$(docker ps --format '{{.Names}} {{.Label "com.docker.compose.project"}} {{.Ports}}' 2>/dev/null |
    awk '$2 != "jaa" && ($0 ~ /:80->/ || $0 ~ /:443->/) { print $1 }' | tr '\n' ' ' || true)"
  if [ -n "${other// /}" ]; then
    say "WARNING another container already publishes port 80 or 443: $other"
    say "        stop and remove it before the first deploy (sudo docker rm -f <name>), or caddy cannot start"
  fi
}

print_next_steps() {
  local file="$JAA_ROOT/.env"
  say "done."
  say "  settings        $JAA_ROOT/deploy.env (what to deploy)   $file (secrets, site address)"
  if [ -z "$(sed -n 's/^ALLOWED_EXTENSION_IDS=//p' "$file" | tail -n 1)" ]; then
    say "  ACTION NEEDED   set ALLOWED_EXTENSION_IDS in $file - the API refuses to start without it"
  fi
  if [ "$(sed -n 's/^APP_ENV=//p' "$file" | tail -n 1)" = "staging" ]; then
    say "  staging code    the demo sign-in access code is AUTH_DEV_ACCESS_CODE in $file:"
    say "                    sudo grep '^AUTH_DEV_ACCESS_CODE=' $file"
  fi
  say "  deploy logs     journalctl -u jaa-deploy -f"
  say "  status          sudo $JAA_ROOT/bin/jaa-deploy --status"
  say "  deploy now      sudo systemctl start jaa-deploy.service      (or wait for the next minute)"
  say "  deploy a sha    sudo $JAA_ROOT/bin/jaa-deploy --sha <40-character commit id>"
  say "  pause           sudo systemctl stop jaa-deploy.timer"
}

main() {
  SITE_ADDRESS="${JAA_SITE_ADDRESS:-}"
  REPO_URL="${JAA_REPO_URL:-}"
  DEPLOY_REF="${JAA_DEPLOY_REF:-production}"
  IMAGE="${JAA_IMAGE:-}"
  APP_ENVIRONMENT="${JAA_ENV:-staging}"
  DEPLOY_MODE="${JAA_DEPLOY_MODE:-pull}"
  EXTENSION_IDS="${JAA_EXTENSION_IDS:-}"
  START=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --site-address) SITE_ADDRESS="${2:?--site-address needs a value}" && shift ;;
      --repo-url) REPO_URL="${2:?--repo-url needs a value}" && shift ;;
      --ref) DEPLOY_REF="${2:?--ref needs a value}" && shift ;;
      --image) IMAGE="${2:?--image needs a value}" && shift ;;
      --env) APP_ENVIRONMENT="${2:?--env needs a value}" && shift ;;
      --mode) DEPLOY_MODE="${2:?--mode needs a value}" && shift ;;
      --extension-ids) EXTENSION_IDS="${2:?--extension-ids needs a value}" && shift ;;
      --no-start) START=0 ;;
      -h | --help)
        sed -n '2,27p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
        exit 0
        ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
    shift
  done
  case "$DEPLOY_MODE" in
    pull | build | auto) ;;
    *) die "--mode must be pull, build or auto" ;;
  esac

  [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
  : "${JAA_ROOT:=/opt/jaa}"
  # SYSROOT exists for the test harness only: it redirects every path under /etc and the swap file.
  SYSROOT="${JAA_SYSROOT:-}"
  HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  DEPLOY_DIR="$(cd "$HERE/.." && pwd)"
  [ -f "$DEPLOY_DIR/env.example" ] || die "$DEPLOY_DIR/env.example not found: run this script from a checkout"

  install_tools
  ensure_swap
  limit_journal
  ensure_docker
  create_directories
  write_env_file
  write_deploy_env
  install_scripts_and_units
  warn_about_port_conflicts
  print_next_steps
}

main "$@"
exit $?
