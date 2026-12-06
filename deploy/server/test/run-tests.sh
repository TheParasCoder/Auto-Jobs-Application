#!/usr/bin/env bash
# shellcheck disable=SC2034
# (SC2034: many variables are only used inside the quoted check expressions that ok() evaluates.)
# Scenario tests for the server scripts (jaa-deploy.sh, release.sh, bootstrap.sh, jaa-backup.sh) with fake
# docker/git/curl/flock/df/systemctl commands: no Docker, no systemd, no root and no network needed.
#
#   bash deploy/server/test/run-tests.sh            VERBOSE=1 shows what every run printed and called
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SERVER="$(cd "$HERE/.." && pwd)"
DEPLOY="$(cd "$SERVER/.." && pwd)"
T="$(mktemp -d "${TMPDIR:-/tmp}/jaa-deploy-test.XXXXXX")"
trap 'rm -rf "$T"' EXIT
bash "$HERE/make-shims.sh" "$T"
export PATH="$T/bin:$PATH"
export JAA_ROOT="$T/root"
unset JAA_IMAGE JAA_REPO_URL JAA_DEPLOY_REF JAA_DEPLOY_MODE JAA_SITE_ADDRESS JAA_ENV JAA_EXTENSION_IDS JOURNAL_STREAM
mkdir -p "$JAA_ROOT"

write_deploy_env() {
  cat >"$JAA_ROOT/deploy.env" <<CONF
JAA_REPO_URL=https://github.com/acme/repo
JAA_DEPLOY_REF=production
JAA_IMAGE=ghcr.io/acme/repo/app
JAA_DEPLOY_MODE=${1:-pull}
JAA_SEED_ON_DEPLOY=1
JAA_MAX_TRANSIENT_RETRIES=3
JAA_HEALTH_TIMEOUT=3
JAA_HEALTH_INTERVAL=0
JAA_WORKER_SETTLE=0
JAA_PULL_RETRY_SLEEP=0
CONF
}
write_deploy_env pull
printf 'APP_ENV=staging\nJAA_SITE_ADDRESS=demo.example\n' >"$JAA_ROOT/.env"

IMG="ghcr.io/acme/repo/app"
# sha 1 -> 1111...1 (40 characters)
sha() { printf '%040d' 0 | tr 0 "$1"; }
# commit <n> [caddy marker]: a fake repository commit holding the REAL deploy files
commit() {
  local dir
  dir="$T/commits/$(sha "$1")"
  rm -rf "$dir"
  mkdir -p "$dir/deploy/server"
  cp "$SERVER/release.sh" "$dir/deploy/server/release.sh"
  cp "$DEPLOY/compose.prod.yml" "$DEPLOY/Caddyfile" "$dir/deploy/"
  if [ -n "${2:-}" ]; then echo "# $2" >>"$dir/deploy/Caddyfile"; fi
  printf '{"name":"x","packageManager":"pnpm@12.26.0"}\n' >"$dir/package.json"
  echo "source of commit $1" >"$dir/README.md"
}
promote() { sha "$1" >"$T/remote-sha"; }
tick() {
  : >"$T/docker.log"
  bash "$SERVER/jaa-deploy.sh" "$@" >"$T/out.log" 2>&1
  RC=$?
  if [ "${VERBOSE:-0}" = 1 ]; then
    echo "    rc=$RC"
    sed -E 's/([0-9a-f])[0-9a-f]{39}/\1\1\1\1\1\1\1/g; s/^/    | /' "$T/out.log"
    sed -E "s#$T#\$T#g; s/([0-9a-f])[0-9a-f]{39}/\1\1\1\1\1\1\1/g; s/^/    > /" "$T/docker.log"
  fi
}
st() { cat "$JAA_ROOT/state/$1" 2>/dev/null || true; }
running() { cat "$T/running" 2>/dev/null || true; }
called() { grep -q -- "$1" "$T/docker.log"; }
no_docker() { [ ! -s "$T/docker.log" ]; }
images() { sort "$T/images" | tr '\n' ' '; }
pass=0
fail=0
ok() {
  if eval "$2"; then
    pass=$((pass + 1))
    echo "  PASS $1"
  else
    fail=$((fail + 1))
    echo "  FAIL $1   [$2]"
    sed 's/^/      | /' "$T/out.log"
  fi
}

echo "1. the deploy branch does not exist yet -> silent no-op"
tick
ok "exit 0" '[ $RC -eq 0 ]'
ok "no docker calls" 'no_docker'
ok "nothing deployed" '[ -z "$(st deployed-sha)" ]'

echo "2. first release: pull, migrate, up, health check, state"
commit 1
promote 1
tick
ok "exit 0" '[ $RC -eq 0 ]'
ok "deployed-sha = 1" '[ "$(st deployed-sha)" = "$(sha 1)" ]'
ok "running = 1" '[ "$(running)" = "$(sha 1)" ]'
ok "no previous-sha yet" '[ -z "$(st previous-sha)" ]'
ok "migrated with the new image" 'grep -qx "$(sha 1)" "$T/migrated"'
ok "image pulled by sha" 'called "pull -q $IMG:$(sha 1)"'
ok "order: config, pull, postgres, migrate, up" 'awk "/config --quiet/{a=NR} /pull -q/{b=NR} /up -d --wait .* postgres/{c=NR} /run --rm -T cli migrate/{d=NR} /up -d --remove-orphans/{e=NR} END{exit !(a && a<b && b<c && c<d && d<e)}" "$T/docker.log"'
ok "fixed project name and the staging profile" 'called "compose --project-name jaa .* --profile staging up -d --remove-orphans"'
ok "release files and source are in place" '[ -f "$JAA_ROOT/releases/$(sha 1)/compose.prod.yml" ] && [ "$(cat "$JAA_ROOT/src/.jaa-sha")" = "$(sha 1)" ] && [ -f "$JAA_ROOT/src/README.md" ]'
ok "Caddyfile copied to the fixed mount directory" 'cmp -s "$DEPLOY/Caddyfile" "$JAA_ROOT/caddy/etc/Caddyfile"'
ok "staging seed ran after the switch" 'grep -qx "$(sha 1)" "$T/seeded"'
ok "last-deploy.json says success" 'grep -q "\"status\":\"success\"" "$JAA_ROOT/state/last-deploy.json" && grep -q "\"sha\":\"$(sha 1)\"" "$JAA_ROOT/state/last-deploy.json"'
ok "no temporary directories left" '[ -z "$(ls -A "$JAA_ROOT" | grep "^\.fetch" || true)" ]'

echo "3. nothing new -> no docker calls at all"
tick
ok "exit 0" '[ $RC -eq 0 ]'
ok "no docker calls" 'no_docker'

echo "4. second release -> previous kept for rollback, caddy not restarted"
: >"$T/caddy-restarts"
commit 2
promote 2
tick
ok "deployed = 2, previous = 1" '[ "$(st deployed-sha)" = "$(sha 2)" ] && [ "$(st previous-sha)" = "$(sha 1)" ]'
ok "images of 1 and 2 kept" '[ "$(images)" = "$IMG:$(sha 1) $IMG:$(sha 2) " ]'
ok "unchanged Caddyfile -> caddy not restarted" '[ ! -s "$T/caddy-restarts" ]'

echo "5. migration fails -> no switch, commit remembered as failed, never retried"
commit 3
promote 3
touch "$T/migrate-fail-$(sha 3)"
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "deployed still 2" '[ "$(st deployed-sha)" = "$(sha 2)" ]'
ok "failed-sha = 3" '[ "$(st failed-sha)" = "$(sha 3)" ]'
ok "running still 2" '[ "$(running)" = "$(sha 2)" ]'
ok "the stack was never switched" '! called "up -d --remove-orphans"'
ok "last-deploy.json says failed" 'grep -q "\"status\":\"failed\"" "$JAA_ROOT/state/last-deploy.json"'
tick
ok "the next tick skips the failed commit silently" '[ $RC -eq 0 ] && no_docker'

echo "6. compose up fails -> rollback to 2 with the previous release's own files"
commit 4
promote 4
touch "$T/up-fail-$(sha 4)"
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "deployed still 2" '[ "$(st deployed-sha)" = "$(sha 2)" ]'
ok "running = 2 again" '[ "$(running)" = "$(sha 2)" ]'
ok "failed-sha = 4" '[ "$(st failed-sha)" = "$(sha 4)" ]'
ok "rollback used release 2's directory, without migrations" 'called "releases/$(sha 2)/compose.prod.yml .*up -d --remove-orphans --no-build \[v=$(sha 2)\]" && ! called "cli migrate \[v=$(sha 2)\]"'
ok "last-deploy.json says rolled-back" 'grep -q "\"status\":\"rolled-back\"" "$JAA_ROOT/state/last-deploy.json"'
tick
ok "not retried" '[ $RC -eq 0 ] && no_docker'

echo "7. containers start but /readyz never reports the new commit -> rollback"
commit 5
promote 5
touch "$T/health-fail-$(sha 5)"
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "running = 2 again" '[ "$(running)" = "$(sha 2)" ]'
ok "failed-sha = 5, deployed still 2" '[ "$(st failed-sha)" = "$(sha 5)" ] && [ "$(st deployed-sha)" = "$(sha 2)" ]'

echo "8. API healthy but the worker is not running -> rollback"
commit 6
promote 6
touch "$T/worker-fail-$(sha 6)"
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "running = 2 again, failed-sha = 6" '[ "$(running)" = "$(sha 2)" ] && [ "$(st failed-sha)" = "$(sha 6)" ]'

echo "9. image not in the registry yet -> nothing touched, retried, then deployed"
commit 7
promote 7
echo 6 >"$T/pull-fail-$(sha 7)"
tick
ok "exit 1 without touching the stack" '[ $RC -eq 1 ] && ! called "up -d" && ! called "cli migrate"'
ok "not marked as failed" '[ "$(st failed-sha)" != "$(sha 7)" ]'
tick
ok "second attempt still waiting" '[ $RC -eq 1 ] && [ "$(st attempts)" = "$(sha 7) 2" ]'
tick
ok "third attempt deploys" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 7)" ] && [ "$(st previous-sha)" = "$(sha 2)" ]'
ok "failed-sha cleared" '[ -z "$(st failed-sha)" ]'
ok "only the images of 7 and 2 are kept" '[ "$(images)" = "$IMG:$(sha 2) $IMG:$(sha 7) " ]'
ok "older release directories removed" '[ "$(ls "$JAA_ROOT/releases" | sort | tr "\n" " ")" = "$(sha 2) $(sha 7) " ]'

echo "10. image never appears -> skipped after JAA_MAX_TRANSIENT_RETRIES ticks"
commit 8
promote 8
echo 99 >"$T/pull-fail-$(sha 8)"
tick
tick
tick
ok "marked as failed after 3 tries" '[ "$(st failed-sha)" = "$(sha 8)" ]'
tick
ok "then silent" '[ $RC -eq 0 ] && no_docker'
rm -f "$T/pull-fail-$(sha 8)"

echo "11. a commit whose release.sh is broken cannot touch the running stack"
commit 9
printf '#!/usr/bin/env bash\nif then fi (((\n' >"$T/commits/$(sha 9)/deploy/server/release.sh"
promote 9
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "no docker calls" 'no_docker'
ok "deployed still 7, failed-sha = 9" '[ "$(st deployed-sha)" = "$(sha 7)" ] && [ "$(st failed-sha)" = "$(sha 9)" ]'

echo "12. a commit without deploy files (or an unknown commit) -> nothing touched"
rm -rf "$T/commits/$(sha 9)"
mkdir -p "$T/commits/$(sha 9)"
echo x >"$T/commits/$(sha 9)/README.md"
rm -f "$JAA_ROOT/state/failed-sha"
rm -rf "$JAA_ROOT/releases/$(sha 9)"
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "no docker calls" 'no_docker'
ok "nothing half-written" '[ ! -e "$JAA_ROOT/releases/$(sha 9)" ] && [ -z "$(ls -A "$JAA_ROOT" | grep "^\.fetch" || true)" ]'
ok "the previously fetched source is untouched" '[ "$(cat "$JAA_ROOT/src/.jaa-sha")" = "$(sha 9)" ] && grep -q "source of commit 9" "$JAA_ROOT/src/README.md"'

echo "13. lock held by another run -> exit"
commit 3
rm -f "$T/migrate-fail-$(sha 3)" "$JAA_ROOT/state/failed-sha" "$JAA_ROOT/state/attempts"
promote 3
touch "$T/lock-held"
tick
ok "timer tick: exit 0, nothing done" '[ $RC -eq 0 ] && grep -q "holds the lock" "$T/out.log" && no_docker'
tick --sha "$(sha 3)"
ok "manual run: exit 1, nothing done" '[ $RC -eq 1 ] && no_docker'
rm -f "$T/lock-held"

echo "14. GitHub unreachable -> warning, the stack keeps running"
touch "$T/git-fail"
tick
ok "exit 0 with a warning" '[ $RC -eq 0 ] && grep -q "WARN cannot resolve" "$T/out.log" && no_docker'
rm -f "$T/git-fail"

echo "15. disk almost full -> prune first; still full -> refuse; enough after pruning -> deploy"
echo "$IMG:$(sha 1)" >>"$T/images"
echo 300 >"$T/free-mb"
tick
ok "refused" '[ $RC -eq 1 ] && grep -q "not enough free disk space" "$T/out.log" && ! called "pull -q"'
ok "pruned before giving up" 'called "image prune -f" && called "builder prune -af" && called "image rm $IMG:$(sha 1)"'
ok "images of the running and previous release survive the prune" '[ "$(images)" = "$IMG:$(sha 2) $IMG:$(sha 7) " ]'
ok "deployed still 7, not marked as failed" '[ "$(st deployed-sha)" = "$(sha 7)" ] && [ -z "$(st failed-sha)" ]'
echo 2500 >"$T/free-after-prune"
echo 300 >"$T/free-mb"
tick
ok "deployed once pruning freed space" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 3)" ] && [ "$(st previous-sha)" = "$(sha 7)" ]'
ok "prune came before the pull" 'awk "/image prune -f/{a=a?a:NR} /pull -q/{b=NR} END{exit !(a && b && a<b)}" "$T/docker.log"'
rm -f "$T/free-after-prune" "$T/free-mb"

echo "16. --reapply: start the deployed release again, no migrations, no pull"
tick --reapply
ok "exit 0" '[ $RC -eq 0 ]'
ok "compose up for the deployed release only" 'called "up -d --remove-orphans --no-build \[v=$(sha 3)\]" && ! called "cli migrate" && ! called "pull -q"'
ok "state unchanged" '[ "$(st deployed-sha)" = "$(sha 3)" ] && [ "$(st previous-sha)" = "$(sha 7)" ]'

echo "17. invalid Compose configuration -> only validated, remembered as failed"
commit 4
rm -f "$T/up-fail-$(sha 4)"
touch "$T/config-fail-$(sha 4)"
promote 4
tick
ok "exit 1" '[ $RC -eq 1 ]'
ok "only compose config was called" '[ "$(grep -c . "$T/docker.log")" -eq 1 ] && called "config --quiet"'
ok "failed-sha = 4, deployed still 3" '[ "$(st failed-sha)" = "$(sha 4)" ] && [ "$(st deployed-sha)" = "$(sha 3)" ]'
rm -f "$T/config-fail-$(sha 4)"

echo "18. --sha: manual rollback to the previous release, then auto-deploy is held"
tick --sha "$(sha 7)"
ok "exit 0" '[ $RC -eq 0 ]'
ok "deployed = 7, previous = 3" '[ "$(st deployed-sha)" = "$(sha 7)" ] && [ "$(st previous-sha)" = "$(sha 3)" ]'
ok "no migrations when going back to the previous release" '! called "cli migrate"'
ok "branch head is held" '[ "$(st held-sha)" = "$(sha 4)" ]'
rm -f "$JAA_ROOT/state/failed-sha"
tick
ok "the next tick does not undo the manual deploy" '[ $RC -eq 0 ] && no_docker && [ "$(st deployed-sha)" = "$(sha 7)" ]'
tick --resume
ok "--resume clears the hold" '[ $RC -eq 0 ] && [ -z "$(st held-sha)" ]'
tick
ok "then the branch head is deployed again" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 4)" ] && [ "$(st previous-sha)" = "$(sha 7)" ]'

echo "19. --sha: manual deploy of a commit that is not the branch head, with migrations"
commit 5
rm -f "$T/health-fail-$(sha 5)"
tick --sha "$(sha 5)"
ok "exit 0, deployed = 5" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 5)" ] && [ "$(running)" = "$(sha 5)" ]'
ok "migrations ran" 'called "cli migrate \[v=$(sha 5)\]"'
tick --sha abc123
ok "a short commit id is refused" '[ $RC -eq 64 ] && no_docker'
tick --sha "$(sha 5)" --bogus
ok "an unknown option is refused" '[ $RC -eq 64 ] && no_docker'
tick --resume

echo "20. --status prints the state without touching anything"
tick --status
ok "status" '[ $RC -eq 0 ] && grep -q "^deployed  $(sha 5)" "$T/out.log" && grep -q "^previous  $(sha 4)" "$T/out.log" && no_docker'

echo "21. a changed Caddyfile restarts caddy"
: >"$T/caddy-restarts"
commit 6 "changed"
rm -f "$T/worker-fail-$(sha 6)"
promote 6
tick
ok "deployed = 6" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 6)" ]'
ok "caddy restarted once" '[ "$(grep -c . "$T/caddy-restarts")" -eq 1 ]'
ok "new Caddyfile in place" 'grep -q "^# changed" "$JAA_ROOT/caddy/etc/Caddyfile"'

echo "22. JAA_DEPLOY_MODE=auto: the pull fails, the image is built on the machine"
write_deploy_env auto
commit 8
echo 99 >"$T/pull-fail-$(sha 8)"
promote 8
tick
ok "deployed = 8" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 8)" ]'
ok "built from /opt/jaa/src with the commit and pnpm version" 'called "build -f $JAA_ROOT/src/deploy/Dockerfile --build-arg GIT_SHA=$(sha 8) --build-arg PNPM_VERSION=12.26.0 -t $IMG:$(sha 8) $JAA_ROOT/src"'
rm -f "$T/pull-fail-$(sha 8)"
write_deploy_env pull

echo "23. production: no staging profile, fixtures container removed, no seed"
printf 'APP_ENV=production\nJAA_SITE_ADDRESS=demo.example\n' >"$JAA_ROOT/.env"
: >"$T/seeded"
commit 9
promote 9
tick
ok "deployed = 9" '[ $RC -eq 0 ] && [ "$(st deployed-sha)" = "$(sha 9)" ]'
ok "up without the staging profile" 'called "compose.prod.yml up -d --remove-orphans --no-build"'
ok "fixtures container removed" 'called "--profile staging rm --stop --force fixtures"'
ok "no seed" '[ ! -s "$T/seeded" ]'
printf 'APP_ENV=staging\nJAA_SITE_ADDRESS=demo.example\n' >"$JAA_ROOT/.env"

echo "24. first deploy ever fails -> nothing to roll back to, reported as critical"
(
  export JAA_ROOT="$T/root2"
  mkdir -p "$JAA_ROOT"
  cp "$T/root/deploy.env" "$T/root/.env" "$JAA_ROOT/"
  commit 1
  touch "$T/health-fail-$(sha 1)"
  promote 1
  : >"$T/docker.log"
  bash "$SERVER/jaa-deploy.sh" >"$T/out.log" 2>&1
  echo $? >"$T/rc"
)
RC="$(cat "$T/rc")"
ok "exit 1" '[ "$RC" -eq 1 ]'
ok "failed-sha recorded, nothing deployed" '[ "$(cat "$T/root2/state/failed-sha")" = "$(sha 1)" ] && [ ! -e "$T/root2/state/deployed-sha" ]'
ok "says that manual action is needed" 'grep -q "CRITICAL" "$T/out.log" && grep -q "rollback-failed" "$T/root2/state/last-deploy.json"'
rm -f "$T/health-fail-$(sha 1)"

echo "25. release.sh refuses a bad commit id"
JAA_IMAGE="$IMG" bash "$SERVER/release.sh" not-a-sha >"$T/out.log" 2>&1
RC=$?
ok "exit 64" '[ $RC -eq 64 ]'

echo "26. jaa-backup: dump, keep the newest 7"
cat >"$T/bin/docker" <<'SH'
#!/usr/bin/env bash
T="$(cd "$(dirname "$0")/.." && pwd)"
case " $* " in
  " ps -q "*) [ -e "$T/no-postgres" ] || echo "cid-postgres" ;;
  " exec cid-postgres pg_dump "*) [ -e "$T/dump-fail" ] && exit 1; echo "-- dump"; echo "select 1;" ;;
  *) exit 1 ;;
esac
SH
mkdir -p "$JAA_ROOT/backups"
for d in 01 02 03 04 05 06 07 08; do echo old >"$JAA_ROOT/backups/jaa-202001${d}T023000Z.sql.gz"; done
bash "$SERVER/jaa-backup.sh" >"$T/out.log" 2>&1
RC=$?
ok "exit 0" '[ $RC -eq 0 ]'
ok "7 files kept, the two oldest removed" '[ "$(ls "$JAA_ROOT/backups" | grep -c .)" -eq 7 ] && [ ! -e "$JAA_ROOT/backups/jaa-20200101T023000Z.sql.gz" ] && [ ! -e "$JAA_ROOT/backups/jaa-20200102T023000Z.sql.gz" ]'
ok "the new dump is a valid gzip of the pg_dump output" '[ "$(gzip -dc "$(ls "$JAA_ROOT"/backups/jaa-*.sql.gz | tail -n 1)" | head -n 1)" = "-- dump" ]'
touch "$T/dump-fail"
bash "$SERVER/jaa-backup.sh" >"$T/out.log" 2>&1
RC=$?
ok "a failing pg_dump leaves no partial file and exits 1" '[ $RC -eq 1 ] && [ "$(ls "$JAA_ROOT/backups" | grep -c .)" -eq 7 ] && [ -z "$(ls "$JAA_ROOT/backups" | grep partial || true)" ]'
rm -f "$T/dump-fail"
touch "$T/no-postgres"
bash "$SERVER/jaa-backup.sh" >"$T/out.log" 2>&1
RC=$?
ok "no postgres container -> exit 1" '[ $RC -eq 1 ] && grep -q "not running" "$T/out.log"'
bash "$HERE/make-shims.sh" "$T"

echo "27. bootstrap: first run creates everything, secrets are generated and never printed"
B="$T/boot"
boot() {
  : >"$T/systemctl.log"
  : >"$T/apt.log"
  JAA_ROOT="$B/opt" JAA_SYSROOT="$B/sys" bash "$SERVER/bootstrap.sh" "$@" >"$T/out.log" 2>&1
  RC=$?
  if [ "${VERBOSE:-0}" = 1 ]; then sed 's/^/    | /' "$T/out.log"; fi
}
val() { sed -n "s/^$2=//p" "$1" | tail -n 1; }
boot --site-address 203-0-113-7.sslip.io --repo-url https://github.com/Acme/Repo --extension-ids abcdefghijklmnopabcdefghijklmnop
E="$B/opt/.env"
ok "exit 0" '[ $RC -eq 0 ]'
ok ".env created for staging with the site address" '[ "$(val "$E" APP_ENV)" = staging ] && [ "$(val "$E" JAA_SITE_ADDRESS)" = 203-0-113-7.sslip.io ] && [ "$(val "$E" PUBLIC_API_ORIGIN)" = https://203-0-113-7.sslip.io ]'
ok "extension ids written" '[ "$(val "$E" ALLOWED_EXTENSION_IDS)" = abcdefghijklmnopabcdefghijklmnop ]'
ok "random secrets of the expected length" '[ "$(val "$E" POSTGRES_PASSWORD | wc -c)" -eq 49 ] && [ "$(val "$E" S3_SECRET_ACCESS_KEY | wc -c)" -eq 65 ] && [ "$(val "$E" AUTH_DEV_ACCESS_CODE | wc -c)" -eq 25 ] && [ "$(val "$E" SAMPLE_EMPLOYER_API_KEY | wc -c)" -eq 49 ]'
ok "each key appears once" '[ "$(grep -c "^POSTGRES_PASSWORD=" "$E")" -eq 1 ] && [ "$(grep -c "^APP_ENV=" "$E")" -eq 1 ]'
ok "no secret in the output, only its location" '! grep -qF "$(val "$E" AUTH_DEV_ACCESS_CODE)" "$T/out.log" && ! grep -qF "$(val "$E" POSTGRES_PASSWORD)" "$T/out.log" && ! grep -qF "$(val "$E" S3_SECRET_ACCESS_KEY)" "$T/out.log" && grep -q "AUTH_DEV_ACCESS_CODE in $E" "$T/out.log"'
ok "deploy.env with a lower-case image name" '[ "$(val "$B/opt/deploy.env" JAA_IMAGE)" = ghcr.io/acme/repo/app ] && [ "$(val "$B/opt/deploy.env" JAA_REPO_URL)" = https://github.com/Acme/Repo ] && [ "$(val "$B/opt/deploy.env" JAA_DEPLOY_REF)" = production ] && [ "$(val "$B/opt/deploy.env" JAA_DEPLOY_MODE)" = pull ]'
ok "scripts installed" '[ -x "$B/opt/bin/jaa-deploy" ] && [ -x "$B/opt/bin/jaa-backup" ] && [ -x "$B/opt/bin/jaa-compose" ] && cmp -s "$SERVER/jaa-deploy.sh" "$B/opt/bin/jaa-deploy"'
ok "units installed and timers enabled" '[ -f "$B/sys/etc/systemd/system/jaa-deploy.timer" ] && [ -f "$B/sys/etc/systemd/system/jaa-backup.service" ] && grep -q "enable --now jaa-deploy.timer jaa-backup.timer" "$T/systemctl.log"'
ok "data directories created" '[ -d "$B/opt/data/postgres" ] && [ -d "$B/opt/data/objects" ] && [ -d "$B/opt/caddy/data" ] && [ -d "$B/opt/backups" ] && [ -d "$B/opt/state" ]'
ok "existing Docker and swap left alone" '[ ! -s "$T/apt.log" ] && [ ! -e "$B/sys/etc/docker/daemon.json" ] && [ ! -e "$B/sys/swapfile" ] && grep -q "Docker is already installed" "$T/out.log"'

echo "28. bootstrap again with other arguments -> existing settings are never overwritten"
cp "$E" "$T/env.before"
cp "$B/opt/deploy.env" "$T/deploy.before"
echo "# old" >"$B/opt/bin/jaa-deploy"
boot --site-address other.example --repo-url https://github.com/other/repo --env production
ok "exit 0" '[ $RC -eq 0 ]'
ok ".env untouched" 'cmp -s "$E" "$T/env.before"'
ok "deploy.env untouched" 'cmp -s "$B/opt/deploy.env" "$T/deploy.before"'
ok "installed scripts are refreshed" 'cmp -s "$SERVER/jaa-deploy.sh" "$B/opt/bin/jaa-deploy"'

echo "29. bootstrap --env production --no-start"
B="$T/boot-prod"
boot --site-address api.example.com --repo-url https://github.com/acme/repo.git --env production --no-start
E="$B/opt/.env"
ok "exit 0" '[ $RC -eq 0 ]'
ok "production without the staging-only keys" '[ "$(val "$E" APP_ENV)" = production ] && ! grep -q "^AUTH_DEV_ENABLED=\|^AUTH_DEV_ACCESS_CODE=\|^FIXTURES_BASE_URL=\|^SAMPLE_EMPLOYER_API_KEY=" "$E"'
ok "image derived from a .git URL" '[ "$(val "$B/opt/deploy.env" JAA_IMAGE)" = ghcr.io/acme/repo/app ]'
ok "timers not enabled" '! grep -q "enable --now jaa-deploy.timer" "$T/systemctl.log"'
ok "asks for the missing extension id" 'grep -q "ACTION NEEDED" "$T/out.log"'

echo "30. bootstrap without a site address on a fresh machine -> refuses, writes no .env"
B="$T/boot-empty"
boot --repo-url https://github.com/acme/repo
ok "exit 1" '[ $RC -eq 1 ] && grep -q "site-address is required" "$T/out.log"'
ok "no .env" '[ ! -e "$B/opt/.env" ]'

echo
echo "RESULT: $pass passed, $fail failed"
[ "$fail" -eq 0 ]
