#!/usr/bin/env bash
# jaa-backup - nightly database dump. Installed as /opt/jaa/bin/jaa-backup, started by jaa-backup.timer.
#
#   pg_dump (inside the postgres container) | gzip  ->  /opt/jaa/backups/jaa-<UTC time>.sql.gz
#
# The newest JAA_BACKUP_KEEP files (default 7) are kept. CV files are NOT part of this dump: they are plain
# files under /opt/jaa/data/objects and need a copy that preserves extended attributes (tar --xattrs).
#
# Restore:  gunzip -c <file> | sudo docker exec -i <postgres container> psql -U jaa -d jaa
set -Eeuo pipefail

log() {
  local prio=""
  if [ -n "${JOURNAL_STREAM:-}" ]; then
    case "$1" in
      ERROR*) prio="<3>" ;;
      WARN*) prio="<4>" ;;
      *) prio="<6>" ;;
    esac
  fi
  printf '%s%s\n' "$prio" "jaa-backup: $*"
}

main() {
  : "${JAA_ROOT:=/opt/jaa}"
  : "${JAA_BACKUP_KEEP:=7}"
  local dir="$JAA_ROOT/backups" container stamp file excess
  mkdir -p "$dir"
  chmod 700 "$dir"

  container="$(docker ps -q --filter label=com.docker.compose.project=jaa \
    --filter label=com.docker.compose.service=postgres | head -n 1)"
  if [ -z "$container" ]; then
    log "ERROR the postgres container is not running - no backup written"
    return 1
  fi

  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  file="$dir/jaa-$stamp.sql.gz"
  # pipefail: a failing pg_dump fails the pipeline, and the partial file never gets its final name.
  if ! docker exec "$container" pg_dump -U jaa -d jaa --no-owner --no-privileges | gzip -c >"$file.partial"; then
    rm -f "$file.partial"
    log "ERROR pg_dump failed - no backup written"
    return 1
  fi
  if [ ! -s "$file.partial" ]; then
    rm -f "$file.partial"
    log "ERROR the dump is empty - no backup written"
    return 1
  fi
  chmod 600 "$file.partial"
  mv -f "$file.partial" "$file"
  log "wrote $file"

  # Keep the newest files. The names sort by time and the shell expands a pattern in sorted order.
  set -- "$dir"/jaa-*.sql.gz
  excess=$(($# - JAA_BACKUP_KEEP))
  while [ "$excess" -gt 0 ]; do
    rm -f "$1"
    log "removed $1"
    shift
    excess=$((excess - 1))
  done
  rm -f "${dir:?}"/*.partial
}

main "$@"
exit $?
