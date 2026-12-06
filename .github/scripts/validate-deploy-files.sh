#!/usr/bin/env bash
# Validates the deployment files with the real tools (CI runners have Docker):
#   - deploy/compose.prod.yml and docker-compose.yml with `docker compose config`
#   - deploy/Caddyfile with `caddy validate`, for staging and for production
set -euo pipefail
cd "$(dirname "$0")/../.."

root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
cp deploy/env.example "$root/.env"

export JAA_ROOT="$root"
export JAA_IMAGE="ghcr.io/example/repo/app"
export JAA_VERSION="0000000000000000000000000000000000000000"
export JAA_SITE_ADDRESS="demo.example"
export PUBLIC_API_ORIGIN="https://demo.example"
export APP_ENV="staging"
export POSTGRES_PASSWORD="0123456789abcdef0123456789abcdef" # gitleaks:allow (throw-away)
export S3_ACCESS_KEY_ID="jaa0123456789abcdef"
export S3_SECRET_ACCESS_KEY="0123456789abcdef0123456789abcdef" # gitleaks:allow (throw-away)

docker compose --project-name jaa -f deploy/compose.prod.yml --profile staging --profile ops config --quiet
echo "deploy/compose.prod.yml is valid"

docker compose -f docker-compose.yml config --quiet
echo "docker-compose.yml is valid"

caddy_image="$(sed -n 's/^ *image: *\(caddy:[^ ]*\) *$/\1/p' deploy/compose.prod.yml | head -n 1)"
if [ -z "$caddy_image" ]; then
  echo "no caddy image found in deploy/compose.prod.yml" >&2
  exit 1
fi
for app_env in staging production; do
  for site in demo.example :80; do
    docker run --rm -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" \
      -e "JAA_SITE_ADDRESS=$site" -e "APP_ENV=$app_env" "$caddy_image" \
      caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
    echo "deploy/Caddyfile is valid for APP_ENV=$app_env, JAA_SITE_ADDRESS=$site ($caddy_image)"
  done
done
