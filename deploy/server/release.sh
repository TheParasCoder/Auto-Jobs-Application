#!/usr/bin/env bash
# deploy/server/release.sh - bring up exactly ONE release. Shipped with every commit and started by
# /opt/jaa/bin/jaa-deploy from /opt/jaa/releases/<sha>/server/release.sh, so the release logic is versioned
# with the code it deploys.
#
#   release.sh <sha> [<previous sha>]
#
# Environment (set by jaa-deploy from /opt/jaa/deploy.env):
#   JAA_IMAGE            image repository without a tag (required)
#   JAA_DEPLOY_MODE      pull (default) | build | auto
#   JAA_RELEASE_MODE     deploy (default) | reapply (same release again, no migrations, no rollback)
#                        | rollback (used by a failed newer release: no migrations, no state changes)
#   JAA_SKIP_MIGRATE     1 = do not run migrations
#   JAA_SEED_ON_DEPLOY   1 = run the demo seed after a successful staging deploy
#   JAA_ROOT             /opt/jaa        JAA_RELEASE_DIR   the directory holding compose.prod.yml
#   JAA_MIN_FREE_MB      600             JAA_HEALTH_TIMEOUT  180 (seconds)
#
# Steps: validate the Compose file -> free disk check (prune when low) -> obtain the image -> migrations in a
# one-off container of the NEW image -> `compose up -d` -> wait until /readyz reports this commit.
# On success: write state/deployed-sha and state/previous-sha, prune images of older releases.
# On failure after the switch: start the previous release again and write state/failed-sha.
#
# Exit codes: 0 live and healthy | 75 nothing was changed, try again later | 78 nothing was changed, the
# configuration is invalid | anything else: failed (rolled back when there was something to roll back to).
set -Eeuo pipefail

log() {
  local prio=""
  if [ -n "${JOURNAL_STREAM:-}" ]; then
    case "$1" in
      CRITICAL*) prio="<2>" ;;
      ERROR*) prio="<3>" ;;
      WARN*) prio="<4>" ;;
      *) prio="<6>" ;;
    esac
  fi
  printf '%s%s\n' "$prio" "release: $*"
}

state_get() {
  if [ -f "$STATE/$1" ]; then cat "$STATE/$1"; fi
}

state_set() {
  printf '%s\n' "$2" >"$STATE/.$1.tmp" && mv -f "$STATE/.$1.tmp" "$STATE/$1"
}

# Value of KEY in /opt/jaa/.env (last assignment wins; a trailing carriage return is dropped).
env_get() {
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | tr -d '\r'
}

compose() {
  JAA_VERSION="$SHA" docker compose --project-name jaa --project-directory "$RELEASE_DIR" \
    --env-file "$ENV_FILE" -f "$RELEASE_DIR/compose.prod.yml" \
    ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} "$@"
}

now_utc() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

# state/last-deploy.json: what happened last, for the operator (`jaa-deploy --status`).
write_last_deploy() {
  local status="$1" reason="${2:-}"
  printf '{"sha":"%s","previous":"%s","mode":"%s","status":"%s","reason":"%s","imageMode":"%s","finishedAt":"%s"}\n' \
    "$SHA" "$PREVIOUS" "$MODE" "$status" "$reason" "$JAA_DEPLOY_MODE" "$(now_utc)" >"$STATE/.last-deploy.tmp" &&
    mv -f "$STATE/.last-deploy.tmp" "$STATE/last-deploy.json"
}

# POSIX `df -Pk` only: Ubuntu 26.04 ships the Rust coreutils, so GNU-only flags are avoided on purpose.
free_mb() {
  local dir="$DOCKER_ROOT"
  if [ ! -d "$dir" ]; then dir="/"; fi
  df -Pk "$dir" 2>/dev/null | awk 'NR==2 {print int($4 / 1024)}'
}

# Removes the images and release directories of every release except the two given ones, then dangling
# layers. `docker image prune -a` is NOT used: it would also delete the previous release (no container uses
# it), and with it the fast rollback.
prune_releases() {
  local keep1="${1:-}" keep2="${2:-}" ref tag dir
  while IFS= read -r ref; do
    case "$ref" in
      "$JAA_IMAGE":*) ;;
      *) continue ;;
    esac
    tag="${ref##*:}"
    if [ "$tag" != "$keep1" ] && [ "$tag" != "$keep2" ]; then
      docker image rm "$ref" >/dev/null 2>&1 || true
    fi
  done < <(docker image ls --format '{{.Repository}}:{{.Tag}}' "$JAA_IMAGE" 2>/dev/null || true)
  docker image prune -f >/dev/null 2>&1 || true
  for dir in "$RELEASES"/*/; do
    [ -d "$dir" ] || continue
    dir="${dir%/}"
    tag="${dir##*/}"
    if [ "$tag" != "$keep1" ] && [ "$tag" != "$keep2" ] && [ "$tag" != "$SHA" ]; then
      rm -rf "$dir"
    fi
  done
}

ensure_disk() {
  local free
  free="$(free_mb)"
  # df unusable: do not block deploys on it.
  if [ -z "$free" ]; then return 0; fi
  if [ "$free" -ge "$JAA_MIN_FREE_MB" ]; then return 0; fi
  log "WARN only ${free} MB free on the Docker disk - pruning old images first"
  prune_releases "$(state_get deployed-sha)" "$(state_get previous-sha)"
  docker builder prune -af >/dev/null 2>&1 || true
  free="$(free_mb)"
  if [ "${free:-0}" -ge "$JAA_MIN_FREE_MB" ]; then return 0; fi
  log "ERROR still only ${free:-0} MB free after pruning (need ${JAA_MIN_FREE_MB} MB)"
  return 1
}

have_image() {
  docker image inspect "$IMAGE_REF" >/dev/null 2>&1
}

pull_image() {
  local attempt
  for attempt in 1 2 3; do
    if docker pull -q "$IMAGE_REF" >/dev/null; then return 0; fi
    log "WARN pulling $IMAGE_REF failed (attempt $attempt of 3)"
    if [ "$attempt" -lt 3 ]; then sleep "$((attempt * JAA_PULL_RETRY_SLEEP))"; fi
  done
  return 1
}

# Emergency path: build on this machine from the source jaa-deploy fetched. Slow, and BuildKit cannot be
# memory-capped, so the running stack may swap while it runs.
build_image() {
  local pnpm_version=""
  if [ "$(cat "$SRC/.jaa-sha" 2>/dev/null || true)" != "$SHA" ]; then
    log "ERROR the source of $SHA is not in $SRC - cannot build"
    return 1
  fi
  pnpm_version="$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"pnpm@\([0-9][0-9.]*\).*/\1/p' "$SRC/package.json" | head -n 1)"
  log "building $IMAGE_REF on this machine"
  if [ -n "$pnpm_version" ]; then
    docker build -f "$SRC/deploy/Dockerfile" --build-arg "GIT_SHA=$SHA" \
      --build-arg "PNPM_VERSION=$pnpm_version" -t "$IMAGE_REF" "$SRC" || return 1
  else
    docker build -f "$SRC/deploy/Dockerfile" --build-arg "GIT_SHA=$SHA" -t "$IMAGE_REF" "$SRC" || return 1
  fi
  docker builder prune -af >/dev/null 2>&1 || true
}

obtain_image() {
  if have_image; then return 0; fi
  # Going back to a release must not depend on a registry or a build: its image has to be here already.
  if [ "$MODE" != "deploy" ]; then return 1; fi
  case "$JAA_DEPLOY_MODE" in
    pull) pull_image ;;
    build) build_image ;;
    auto) pull_image || build_image ;;
    *)
      log "ERROR unknown JAA_DEPLOY_MODE '$JAA_DEPLOY_MODE' (pull | build | auto)"
      return 1
      ;;
  esac
}

# The Caddyfile is mounted from a fixed directory, so the caddy container survives a release whose
# Caddyfile did not change.
sync_caddyfile() {
  local target="$JAA_ROOT/caddy/etc/Caddyfile"
  CADDY_CHANGED=0
  mkdir -p "$JAA_ROOT/caddy/etc"
  if ! cmp -s "$RELEASE_DIR/Caddyfile" "$target"; then
    cp "$RELEASE_DIR/Caddyfile" "$target.tmp" && mv -f "$target.tmp" "$target"
    CADDY_CHANGED=1
  fi
}

# The website (deploy/site) is served by caddy from a fixed, bind-mounted directory. The directory itself
# must stay the same (a bind mount keeps pointing at a replaced directory's old inode), so its CONTENT is
# updated in place: new and changed files are copied over, files the release no longer has are removed.
# Caddy reads the files on every request: no restart. The download directory is only created here; its
# content comes from publish-extension.sh. A release without deploy/site leaves the website as it is.
sync_site() {
  local src="$RELEASE_DIR/site" target="$JAA_ROOT/caddy/site" file
  mkdir -p "$target" "$JAA_ROOT/downloads"
  if [ ! -d "$src" ]; then return 0; fi
  cp -R "$src/." "$target/" || return 1
  while IFS= read -r file; do
    if [ ! -e "$src/$file" ]; then rm -f "$target/$file"; fi
  done < <(cd "$target" && find . -type f)
  chmod -R a+rX "$target" || true
}

# Healthy means: /readyz answers 200 AND reports this commit, so a stale container cannot pass.
wait_healthy() {
  local tries="$JAA_HEALTH_TIMEOUT" body="" i
  if [ "$JAA_HEALTH_INTERVAL" -gt 0 ]; then
    tries=$(((JAA_HEALTH_TIMEOUT + JAA_HEALTH_INTERVAL - 1) / JAA_HEALTH_INTERVAL))
  fi
  for ((i = 0; i < tries; i++)); do
    body="$(curl -fsS --max-time 3 "$JAA_HEALTH_URL" 2>/dev/null || true)"
    case "$body" in
      *"$SHA"*) return 0 ;;
    esac
    sleep "$JAA_HEALTH_INTERVAL"
  done
  log "ERROR $JAA_HEALTH_URL never reported $SHA within ${JAA_HEALTH_TIMEOUT}s (last answer: ${body:0:200})"
  return 1
}

# "running restart-count" of one service's container, or nothing when it does not exist.
container_state() {
  local id
  id="$(compose ps -q "$1" 2>/dev/null | head -n 1)" || true
  if [ -z "$id" ]; then return 0; fi
  docker inspect -f '{{.State.Running}} {{.RestartCount}}' "$id" 2>/dev/null || true
}

# The worker has no HTTP endpoint: it must be running and must not have restarted while we watched.
worker_running() {
  local first second
  first="$(container_state worker)"
  sleep "$JAA_WORKER_SETTLE"
  second="$(container_state worker)"
  case "$second" in
    "true "*) ;;
    *)
      log "ERROR the worker container is not running (state: ${second:-missing})"
      return 1
      ;;
  esac
  if [ "$first" != "$second" ]; then
    log "ERROR the worker container keeps restarting (state: $first -> $second)"
    return 1
  fi
}

switch_to_release() {
  local caddy_before caddy_after
  caddy_before="$(compose ps -q caddy 2>/dev/null | head -n 1)" || true
  sync_caddyfile
  # A website that could not be copied must not stop the release: caddy keeps serving the previous copy.
  sync_site || log "WARN the website files could not be copied to $JAA_ROOT/caddy/site"
  compose up -d --remove-orphans --no-build || return 1
  if [ "$APP_ENV" != "staging" ]; then
    # A service of a disabled profile is not an orphan: remove the staging-only container explicitly.
    compose --profile staging rm --stop --force fixtures >/dev/null 2>&1 || true
  fi
  caddy_after="$(compose ps -q caddy 2>/dev/null | head -n 1)" || true
  if [ "$CADDY_CHANGED" = 1 ] && [ -n "$caddy_before" ] && [ "$caddy_before" = "$caddy_after" ]; then
    log "the Caddyfile changed - restarting caddy"
    compose restart caddy || return 1
  fi
  wait_healthy || return 1
  worker_running || return 1
}

# Starts the previous release again with ITS OWN release script, Compose file and Caddyfile.
rollback() {
  local dir="$RELEASES/$PREVIOUS"
  if [ -z "$PREVIOUS" ] || [ "$PREVIOUS" = "$SHA" ]; then
    log "WARN there is no previous release to go back to"
    return 1
  fi
  log "rolling back to $PREVIOUS"
  if [ -f "$dir/server/release.sh" ] && [ -f "$dir/compose.prod.yml" ] && bash -n "$dir/server/release.sh" 2>/dev/null; then
    JAA_RELEASE_MODE=rollback JAA_RELEASE_DIR="$dir" bash "$dir/server/release.sh" "$PREVIOUS" ""
    return $?
  fi
  log "WARN the files of release $PREVIOUS are gone - starting its image with this release's Compose file"
  (
    SHA="$PREVIOUS"
    IMAGE_REF="$JAA_IMAGE:$SHA"
    have_image && compose up -d --remove-orphans --no-build && wait_healthy
  )
}

# Nothing was changed and a later try can succeed.
finish_transient() {
  HANDLED=1
  log "WARN $1 - nothing was changed"
  if [ "$MODE" != "rollback" ]; then write_last_deploy waiting "$1" || true; fi
  exit 75
}

# Failed before the switch: the running release was never touched.
finish_failed() {
  HANDLED=1
  log "ERROR $1 - the running release was not touched"
  if [ "$MODE" = "deploy" ]; then state_set failed-sha "$SHA" || true; fi
  if [ "$MODE" != "rollback" ]; then write_last_deploy failed "$1" || true; fi
  exit "${2:-1}"
}

# Failed after the switch started.
finish_switch_failed() {
  HANDLED=1
  log "ERROR $1"
  case "$MODE" in
    rollback) exit 1 ;;
    reapply)
      write_last_deploy failed "$1" || true
      exit 1
      ;;
  esac
  state_set failed-sha "$SHA" || true
  if rollback; then
    log "rolled back to $PREVIOUS"
    write_last_deploy rolled-back "$1" || true
    exit 1
  fi
  log "CRITICAL release $SHA failed and the rollback did not succeed - manual action needed"
  write_last_deploy rollback-failed "$1" || true
  exit 2
}

on_exit() {
  local rc=$?
  trap - EXIT
  if [ "$rc" -ne 0 ] && [ "$HANDLED" != 1 ]; then
    log "ERROR the release script stopped unexpectedly (rc=$rc)"
    if [ "$MODE" = "deploy" ]; then
      state_set failed-sha "$SHA" || true
      if [ "$SWITCHED" = 1 ]; then rollback || log "CRITICAL the rollback did not succeed - manual action needed"; fi
      write_last_deploy failed unexpected-error || true
    fi
  fi
  exit "$rc"
}

main() {
  SHA="${1:-}"
  PREVIOUS="${2:-}"
  if ! [[ "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
    echo "usage: release.sh <40-character commit id> [<previous commit id>]" >&2
    exit 64
  fi

  MODE="${JAA_RELEASE_MODE:-deploy}"
  : "${JAA_ROOT:=/opt/jaa}"
  : "${JAA_IMAGE:?JAA_IMAGE is not set (see /opt/jaa/deploy.env)}"
  : "${JAA_DEPLOY_MODE:=pull}"
  : "${JAA_MIN_FREE_MB:=600}"
  : "${JAA_HEALTH_URL:=http://127.0.0.1:8787/readyz}"
  : "${JAA_HEALTH_TIMEOUT:=180}"
  : "${JAA_HEALTH_INTERVAL:=3}"
  : "${JAA_WORKER_SETTLE:=8}"
  : "${JAA_PULL_RETRY_SLEEP:=10}"
  : "${JAA_SEED_ON_DEPLOY:=0}"
  : "${DOCKER_ROOT:=/var/lib/docker}"
  RELEASE_DIR="${JAA_RELEASE_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
  ENV_FILE="${JAA_ENV_FILE:-$JAA_ROOT/.env}"
  STATE="$JAA_ROOT/state"
  RELEASES="$JAA_ROOT/releases"
  SRC="$JAA_ROOT/src"
  IMAGE_REF="$JAA_IMAGE:$SHA"
  PROFILE_ARGS=()
  HANDLED=0
  SWITCHED=0
  CADDY_CHANGED=0
  export JAA_ROOT JAA_IMAGE
  mkdir -p "$STATE" "$RELEASES"
  trap on_exit EXIT
  trap 'exit 143' TERM INT

  if [ ! -r "$ENV_FILE" ]; then
    finish_failed "$ENV_FILE is missing (run deploy/server/bootstrap.sh)" 78
  fi
  APP_ENV="$(env_get APP_ENV)"
  if [ "$APP_ENV" = "staging" ]; then PROFILE_ARGS=(--profile staging); fi
  log "$MODE $SHA (previous: ${PREVIOUS:-none}, environment: ${APP_ENV:-unset}, image: $JAA_DEPLOY_MODE)"

  # 1. Bad YAML or a missing variable: stop before touching anything.
  if ! compose config --quiet; then
    finish_failed "the Compose configuration is invalid (check $ENV_FILE)" 78
  fi

  # 2. Disk, then the images. Third-party images are only fetched when missing, so a rollback or a
  #    re-apply never depends on a registry.
  if [ "$MODE" = "deploy" ] && ! ensure_disk; then
    finish_transient "not enough free disk space"
  fi
  if ! obtain_image; then
    if [ "$MODE" = "deploy" ]; then finish_transient "image $IMAGE_REF is not available yet"; fi
    finish_failed "image $IMAGE_REF is not on this machine"
  fi
  if ! compose pull --quiet --policy missing; then
    finish_transient "a service image could not be pulled"
  fi

  # 3. Migrations run in a one-off container of the NEW image while the old release keeps serving.
  #    They are forward-only and must stay compatible with the previous release (expand/contract).
  if [ "$MODE" = "deploy" ] && [ "${JAA_SKIP_MIGRATE:-0}" != 1 ]; then
    if ! compose up -d --wait --wait-timeout 120 postgres; then
      finish_failed "the database did not become healthy"
    fi
    if ! compose run --rm -T cli migrate; then
      finish_failed "the database migration failed"
    fi
  fi

  # 4. Switch and prove that the new commit is the one answering.
  SWITCHED=1
  if ! switch_to_release; then
    finish_switch_failed "release $SHA did not become healthy"
  fi

  # 5. Record the result.
  HANDLED=1
  if [ "$MODE" = "rollback" ]; then
    log "$SHA is running again"
    exit 0
  fi
  if [ "$MODE" = "deploy" ]; then
    if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$SHA" ]; then state_set previous-sha "$PREVIOUS"; fi
    state_set deployed-sha "$SHA"
    rm -f "$STATE/failed-sha"
    if [ "$APP_ENV" = "staging" ] && [ "$JAA_SEED_ON_DEPLOY" = 1 ]; then
      compose run --rm -T cli seed || log "WARN the demo seed failed - the release itself is live"
    fi
    prune_releases "$SHA" "$(state_get previous-sha)"
  fi
  write_last_deploy success "" || true
  log "$SHA is live and healthy"
  exit 0
}

# bash reads a script while it runs: everything is in functions and the file ends right after main().
main "$@"
exit $?
