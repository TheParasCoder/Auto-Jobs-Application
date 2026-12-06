#!/usr/bin/env bash
# jaa-compose - `docker compose` for the release that is deployed, with the right project, files and profile.
# Installed as /opt/jaa/bin/jaa-compose.
#
#   sudo /opt/jaa/bin/jaa-compose ps
#   sudo /opt/jaa/bin/jaa-compose logs --tail 100 -f api
#   sudo /opt/jaa/bin/jaa-compose run --rm cli seed
#   sudo /opt/jaa/bin/jaa-compose run --rm cli grants:list
#   sudo /opt/jaa/bin/jaa-compose run --rm cli kill-switch:set global on --reason "<why>"
#   sudo /opt/jaa/bin/jaa-compose run --rm cli boards:sync
#   sudo /opt/jaa/bin/jaa-compose run --rm cli --help        (every command: migrate, seed, boards:sync,
#                                                            grants:add|revoke|list, kill-switch:set)
#
# To change what is running use jaa-deploy (--sha, --reapply): it migrates, health-checks and rolls back.
set -Eeuo pipefail

main() {
  : "${JAA_ROOT:=/opt/jaa}"
  : "${JAA_DEPLOY_CONFIG:=$JAA_ROOT/deploy.env}"
  if [ -r "$JAA_DEPLOY_CONFIG" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$JAA_DEPLOY_CONFIG"
    set +a
  fi
  : "${JAA_IMAGE:?set JAA_IMAGE in $JAA_DEPLOY_CONFIG}"
  local env_file="${JAA_ENV_FILE:-$JAA_ROOT/.env}" sha="" dir app_env
  local -a profile=()

  if [ -f "$JAA_ROOT/state/deployed-sha" ]; then sha="$(cat "$JAA_ROOT/state/deployed-sha")"; fi
  if [ -z "$sha" ]; then
    echo "jaa-compose: nothing is deployed yet (see: jaa-deploy --status)" >&2
    return 1
  fi
  dir="$JAA_ROOT/releases/$sha"
  if [ ! -f "$dir/compose.prod.yml" ]; then
    echo "jaa-compose: $dir/compose.prod.yml is missing (run: jaa-deploy --reapply)" >&2
    return 1
  fi
  app_env="$(sed -n 's/^APP_ENV=//p' "$env_file" | tail -n 1 | tr -d '\r')"
  if [ "$app_env" = "staging" ]; then profile=(--profile staging); fi

  export JAA_ROOT JAA_IMAGE JAA_VERSION="$sha"
  exec docker compose --project-name jaa --project-directory "$dir" --env-file "$env_file" \
    -f "$dir/compose.prod.yml" ${profile[@]+"${profile[@]}"} "$@"
}

main "$@"
