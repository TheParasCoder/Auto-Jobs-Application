#!/usr/bin/env bash
# jaa-deploy - pull-based continuous deployment for one small server.
# Installed once as /opt/jaa/bin/jaa-deploy by bootstrap.sh and started every minute by jaa-deploy.timer.
# Everything it prints goes to the journal:  journalctl -u jaa-deploy
#
#   jaa-deploy                 timer tick: deploy the commit the deploy branch points to, if it is new
#   jaa-deploy --sha <sha>     deploy exactly this commit now (manual deploy or rollback); auto-deploy then
#                              waits until the deploy branch moves again
#   jaa-deploy --no-migrate    with --sha: do not run database migrations
#   jaa-deploy --reapply       start the deployed release again, e.g. after editing /opt/jaa/.env
#   jaa-deploy --resume        forget the failed and the held commit, so the next tick tries again
#   jaa-deploy --status        print what is deployed
#
# This file is deliberately small and stable and never replaces itself. Everything that changes with the
# product lives in deploy/server/release.sh, which is taken from the commit being deployed.
#
# Settings: /opt/jaa/deploy.env (template: deploy/deploy.env.example). State: /opt/jaa/state/
#   deployed-sha  previous-sha  failed-sha  held-sha  attempts  last-deploy.json  lock
set -Eeuo pipefail

# Under systemd a leading <N> sets the journal priority:  journalctl -u jaa-deploy -p err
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
  printf '%s%s\n' "$prio" "jaa-deploy: $*"
}

usage() {
  cat <<'USAGE'
usage: jaa-deploy [--sha <40-character commit id> [--no-migrate]] | --reapply | --resume | --status
  (no argument)   deploy the commit the deploy branch points to, if it is new
  --sha <sha>     deploy exactly this commit now (manual deploy or rollback)
  --no-migrate    with --sha: do not run database migrations
  --reapply       start the deployed release again, e.g. after editing /opt/jaa/.env
  --resume        forget the failed and the held commit, so the next tick tries again
  --status        print what is deployed
USAGE
}

state_get() {
  if [ -f "$STATE/$1" ]; then cat "$STATE/$1"; fi
}

state_set() {
  printf '%s\n' "$2" >"$STATE/.$1.tmp" && mv -f "$STATE/.$1.tmp" "$STATE/$1"
}

is_sha() {
  [[ "$1" =~ ^[0-9a-f]{40}$ ]]
}

# Prints the commit the deploy branch points to. Fails when GitHub is unreachable or the branch is missing.
resolve_ref() {
  local ref="$JAA_DEPLOY_REF" out sha
  case "$ref" in
    refs/*) ;;
    *) ref="refs/heads/$ref" ;;
  esac
  out="$(timeout 30 git ls-remote --exit-code "$JAA_REPO_URL" "$ref" 2>/dev/null)" || return 1
  sha="${out%%[[:space:]]*}"
  is_sha "$sha" || return 1
  printf '%s\n' "$sha"
}

bundle_ok() {
  [ -f "$1/server/release.sh" ] && [ -f "$1/compose.prod.yml" ] && [ -f "$1/Caddyfile" ]
}

# GitHub serves any commit of a public repository as a tarball, without credentials and without a clone.
# `git get-tar-commit-id` reads the commit id GitHub embeds in the archive, so a wrong or cut-off download
# is never used.
fetch_tarball() {
  local sha="$1" out="$2" slug tgz got
  case "$JAA_REPO_URL" in
    https://github.com/*) slug="${JAA_REPO_URL#https://github.com/}" ;;
    *) return 1 ;;
  esac
  slug="${slug%/}"
  slug="${slug%.git}"
  tgz="$out.tgz"
  curl -fsSL --retry 3 --max-time 180 -o "$tgz" "https://codeload.github.com/${slug}/tar.gz/${sha}" || return 1
  got="$(gzip -dc "$tgz" | git get-tar-commit-id)" || return 1
  [ "$got" = "$sha" ] || return 1
  mkdir -p "$out" || return 1
  tar -xzf "$tgz" -C "$out" --strip-components=1 || return 1
  rm -f "$tgz"
}

# Fallback for repositories that are not on github.com: a shallow fetch of exactly this commit.
fetch_git() {
  local sha="$1" out="$2"
  rm -rf "$out"
  git init -q "$out" || return 1
  timeout 300 git -C "$out" fetch -q --depth 1 "$JAA_REPO_URL" "$sha" || return 1
  git -C "$out" -c advice.detachedHead=false checkout -q FETCH_HEAD || return 1
  [ "$(git -C "$out" rev-parse HEAD)" = "$sha" ] || return 1
  rm -rf "$out/.git"
}

# Source of <sha> -> $JAA_ROOT/src, and its deploy/ directory -> $JAA_ROOT/releases/<sha>/.
# Everything is prepared in a temporary directory first, so a failed download leaves nothing half-written.
fetch_release() {
  local sha="$1" dir="$RELEASES/$1" tmp
  if bundle_ok "$dir" && [ "$(cat "$SRC/.jaa-sha" 2>/dev/null || true)" = "$sha" ]; then
    return 0
  fi
  tmp="$(mktemp -d "$JAA_ROOT/.fetch.XXXXXX")" || return 1
  if fetch_tarball "$sha" "$tmp/src" 2>/dev/null || fetch_git "$sha" "$tmp/src" 2>/dev/null; then
    if bundle_ok "$tmp/src/deploy"; then
      printf '%s\n' "$sha" >"$tmp/src/.jaa-sha"
      if cp -R "$tmp/src/deploy" "$tmp/bundle"; then
        rm -rf "$dir" "$SRC"
        mv "$tmp/bundle" "$dir" && mv "$tmp/src" "$SRC" && rm -rf "$tmp" && return 0
      fi
    else
      log "ERROR commit $sha has no deploy/server/release.sh, deploy/compose.prod.yml or deploy/Caddyfile"
    fi
  fi
  rm -rf "$tmp"
  return 1
}

# Runs the release script OF THAT COMMIT. $3 = deploy | reapply.
run_release() {
  local sha="$1" previous="$2" mode="$3" dir="$RELEASES/$1"
  if ! bash -n "$dir/server/release.sh" 2>/dev/null; then
    log "ERROR the release script of $sha does not parse - nothing was changed"
    return 70
  fi
  # The lock stays with this process: children must not keep it open.
  JAA_RELEASE_MODE="$mode" JAA_RELEASE_DIR="$dir" \
    timeout "$JAA_RELEASE_TIMEOUT" bash "$dir/server/release.sh" "$sha" "$previous" 9>&-
}

# A commit whose bundle or image cannot be fetched is retried on the next ticks, then skipped.
park_after_retries() {
  local sha="$1" n=0 seen
  seen="$(state_get attempts)"
  if [ "${seen%% *}" = "$sha" ]; then n="${seen##* }"; fi
  n=$((n + 1))
  state_set attempts "$sha $n"
  if [ "$n" -ge "$JAA_MAX_TRANSIENT_RETRIES" ]; then
    log "ERROR $sha could not be deployed $n times - skipping it until $JAA_DEPLOY_REF moves (retry: jaa-deploy --resume)"
    state_set failed-sha "$sha"
  fi
}

print_status() {
  printf 'deployed  %s\n' "$(state_get deployed-sha)"
  printf 'previous  %s\n' "$(state_get previous-sha)"
  printf 'failed    %s\n' "$(state_get failed-sha)"
  printf 'held      %s\n' "$(state_get held-sha)"
  if [ -f "$STATE/last-deploy.json" ]; then
    printf 'last      %s\n' "$(cat "$STATE/last-deploy.json")"
  fi
}

main() {
  local action="tick" manual_sha="" skip_migrate=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --sha)
        action="sha"
        manual_sha="${2:-}"
        shift
        ;;
      --no-migrate) skip_migrate=1 ;;
      --reapply) action="reapply" ;;
      --resume) action="resume" ;;
      --status) action="status" ;;
      -h | --help)
        usage
        return 0
        ;;
      *)
        usage >&2
        return 64
        ;;
    esac
    shift
  done

  : "${JAA_ROOT:=/opt/jaa}"
  : "${JAA_DEPLOY_CONFIG:=$JAA_ROOT/deploy.env}"
  if [ -r "$JAA_DEPLOY_CONFIG" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$JAA_DEPLOY_CONFIG"
    set +a
  fi
  : "${JAA_REPO_URL:?set JAA_REPO_URL in $JAA_DEPLOY_CONFIG}"
  : "${JAA_IMAGE:?set JAA_IMAGE in $JAA_DEPLOY_CONFIG}"
  : "${JAA_DEPLOY_REF:=production}"
  : "${JAA_DEPLOY_MODE:=pull}"
  : "${JAA_MAX_TRANSIENT_RETRIES:=15}"
  : "${JAA_RELEASE_TIMEOUT:=1500}"
  export JAA_ROOT JAA_REPO_URL JAA_IMAGE JAA_DEPLOY_REF JAA_DEPLOY_MODE GIT_TERMINAL_PROMPT=0

  STATE="$JAA_ROOT/state"
  RELEASES="$JAA_ROOT/releases"
  SRC="$JAA_ROOT/src"
  mkdir -p "$STATE" "$RELEASES"

  if [ "$action" = "status" ]; then
    print_status
    return 0
  fi

  exec 9>"$STATE/lock"
  if ! flock -n 9; then
    log "another run holds the lock - nothing done"
    if [ "$action" = "tick" ]; then return 0; fi
    return 1
  fi

  local current target previous rc=0
  current="$(state_get deployed-sha)"

  case "$action" in
    resume)
      rm -f "$STATE/failed-sha" "$STATE/held-sha" "$STATE/attempts"
      log "cleared the failed and held commits - the next tick deploys $JAA_DEPLOY_REF again"
      return 0
      ;;
    reapply)
      if [ -z "$current" ]; then
        log "ERROR nothing is deployed yet"
        return 1
      fi
      if ! bundle_ok "$RELEASES/$current" && ! fetch_release "$current"; then
        log "ERROR the files of release $current are missing and could not be fetched again"
        return 1
      fi
      log "re-applying $current"
      run_release "$current" "$(state_get previous-sha)" reapply || rc=$?
      if [ "$rc" -ne 0 ]; then log "ERROR re-applying $current failed (rc=$rc)"; fi
      return "$rc"
      ;;
    sha)
      if ! is_sha "$manual_sha"; then
        log "ERROR --sha needs a full 40-character commit id"
        return 64
      fi
      target="$manual_sha"
      ;;
    tick)
      if ! target="$(resolve_ref)"; then
        log "WARN cannot resolve $JAA_DEPLOY_REF of $JAA_REPO_URL (network down, or the branch does not exist yet)"
        return 0
      fi
      # The normal, silent cases: nothing new, a commit that already failed, or a manual deploy is held.
      if [ "$target" = "$current" ]; then return 0; fi
      if [ "$target" = "$(state_get failed-sha)" ]; then return 0; fi
      if [ "$target" = "$(state_get held-sha)" ]; then return 0; fi
      ;;
  esac

  log "new release $target (running: ${current:-none})"
  if ! fetch_release "$target"; then
    log "ERROR cannot fetch the source of $target"
    if [ "$action" = "tick" ]; then park_after_retries "$target"; fi
    return 1
  fi

  previous="$current"
  if [ "$target" = "$current" ]; then previous="$(state_get previous-sha)"; fi
  if [ "$action" = "sha" ] && [ "$target" = "$(state_get previous-sha)" ]; then
    # Going back to the previous release: its schema is already in place.
    skip_migrate=1
  fi

  JAA_SKIP_MIGRATE="$skip_migrate" run_release "$target" "$previous" deploy || rc=$?

  if [ "$rc" -eq 0 ]; then
    rm -f "$STATE/attempts"
    log "OK $target is live"
    if [ "$action" = "sha" ]; then
      local head=""
      head="$(resolve_ref || true)"
      if [ -n "$head" ] && [ "$head" != "$target" ]; then
        state_set held-sha "$head"
        log "WARN auto-deploy is held: $JAA_DEPLOY_REF points to $head, which is skipped until the branch moves (undo: jaa-deploy --resume)"
      else
        rm -f "$STATE/held-sha"
      fi
    else
      rm -f "$STATE/held-sha"
    fi
    return 0
  fi

  if [ "$rc" -eq 75 ]; then
    # The release script changed nothing (image not available yet, registry down, disk full).
    log "WARN release $target cannot be deployed yet (rc=75) - the running version is untouched"
    if [ "$action" = "tick" ]; then park_after_retries "$target"; fi
    return 1
  fi

  # The release script records its own failures. This covers a script that could not even do that.
  if [ "$(state_get deployed-sha)" != "$target" ] && [ "$(state_get failed-sha)" != "$target" ]; then
    state_set failed-sha "$target"
  fi
  log "ERROR release $target failed (rc=$rc) - running: $(state_get deployed-sha)"
  return 1
}

# bash reads a script while it runs. Wrapping everything in main() and exiting right after it guarantees
# that a file replaced during a run is never executed half old, half new.
main "$@"
exit $?
