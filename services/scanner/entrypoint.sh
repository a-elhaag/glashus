#!/bin/sh
# Commands: selftest (default), serve, scan <file> [<uid> <fileId>], update-mirror.
# Setup failures exit with 2, because 1 means "blocked".
set -eu

APP=/app/services/scanner
DB_DIR=/var/lib/clamav
CLAMD_LOG=/tmp/clamd.log
START_TIMEOUT_SECONDS=180

fail() {
  echo "scanner: $1" >&2
  exit 2
}

download_signatures() {
  freshclam --stdout >&2 || fail "freshclam could not download signatures"
}

mirror() {
  node "$APP/dist/mirror.js" "$1" "$CLAMAV_DB_BUCKET" "$DB_DIR" ||
    fail "mirror $1 failed for bucket $CLAMAV_DB_BUCKET"
}

load_signatures() {
  if [ -n "${CLAMAV_DB_BUCKET:-}" ]; then
    mirror pull
  else
    echo "scanner: CLAMAV_DB_BUCKET is not set, downloading from ClamAV" >&2
    download_signatures
  fi
}

start_clamd() {
  clamd >"$CLAMD_LOG" 2>&1 &
  clamd_pid=$!
  waited=0
  until clamdscan --ping 1 >/dev/null 2>&1; do
    if ! kill -0 "$clamd_pid" 2>/dev/null; then
      cat "$CLAMD_LOG" >&2
      fail "clamd stopped while starting"
    fi
    if [ "$waited" -ge "$START_TIMEOUT_SECONDS" ]; then
      cat "$CLAMD_LOG" >&2
      fail "clamd was not ready after ${START_TIMEOUT_SECONDS}s"
    fi
    waited=$((waited + 1))
    sleep 1
  done
}

command=${1:-selftest}
if [ "$#" -gt 0 ]; then shift; fi

case "$command" in
  selftest)
    load_signatures
    start_clamd
    exec node "$APP/dist/selftest.js"
    ;;
  serve)
    load_signatures
    start_clamd
    exec node "$APP/dist/server.js"
    ;;
  scan)
    [ "$#" -eq 1 ] || [ "$#" -eq 3 ] || fail "usage: scan <file> [<uid> <fileId>]"
    load_signatures
    start_clamd
    exec node "$APP/dist/cli.js" "$@"
    ;;
  update-mirror)
    [ -n "${CLAMAV_DB_BUCKET:-}" ] || fail "CLAMAV_DB_BUCKET is required"
    mirror seed
    download_signatures
    mirror push
    ;;
  *)
    fail "unknown command: $command"
    ;;
esac
