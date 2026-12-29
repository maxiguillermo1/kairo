#!/usr/bin/env bash
# Every journey in cloud/, against a disposable server with made-up people.
#   bash cloud/lab.sh            a Postgres and a small stand-in for Supabase's servers, made and removed here
#   LAB_IN=<folder> LAB_OPEN=1 …      another product's journeys, one that is not end-to-end encrypted
#   LAB_URL=… LAB_API_KEY=… LAB_DB_URL=… bash cloud/lab.sh     a server that is already running (CI: the real ones)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
[[ -n "${LAB_DB_URL:-}" && "$LAB_DB_URL" != *@127.0.0.1:* && "$LAB_DB_URL" != *@localhost:* ]] && { echo "only a server on this machine" >&2; exit 1; }
if [[ -z "${LAB_URL:-}" ]]; then
  bin="$(dirname "$(ls /usr/lib/postgresql/*/bin/initdb "$(command -v initdb || true)" 2>/dev/null | tail -1)")"
  work="$(mktemp -d)"
  as=(); if [[ $(id -u) == 0 ]]; then chown postgres "$work"; as=(setpriv --reuid=postgres --regid=postgres --clear-groups); fi
  gateway=""
  stop() { [[ -n "$gateway" ]] && kill "$gateway" 2>/dev/null; "${as[@]}" "$bin/pg_ctl" -D "$work/db" -m immediate stop >/dev/null 2>&1; rm -rf "$work"; }
  trap 'status=$?; stop || true; exit $status' EXIT
  "${as[@]}" "$bin/initdb" -D "$work/db" -U postgres -A trust >/dev/null
  # Another lab may be running: a port that is taken is passed over.
  for _ in 1 2 3 4 5; do
    port=$((20000 + RANDOM % 20000))
    "${as[@]}" "$bin/pg_ctl" -D "$work/db" -o "-p $port -k $work -c listen_addresses=127.0.0.1" -l "$work/log" -w start >/dev/null 2>&1 && break
    port=""
  done
  [[ -n "$port" ]] || { echo "THE SERVER DID NOT START" >&2; exit 3; }
  export LAB_DB_URL="postgresql://postgres@127.0.0.1:$port/postgres" LAB_API_KEY=none
  psql "$LAB_DB_URL" -Xq -v ON_ERROR_STOP=1 -f "$here/gateway/local-auth.sql" -f "$here"/supabase/migrations/*.sql
  [[ -n "${LAB_OPEN:-}" ]] && psql "$LAB_DB_URL" -Xqc 'update vault_private.settings set sealed_only = false'
  [[ -d "$here/gateway/node_modules" ]] || (cd "$here/gateway" && npm install --silent --no-audit --no-fund)
  # It takes any port that is free and says which.
  node "$here/gateway/server.mjs" 0 "$LAB_DB_URL" "$(head -c 32 /dev/urandom | base64)" >"$work/gateway.log" &
  gateway=$!
  for _ in $(seq 300); do grep -qs ready "$work/gateway.log" && break; sleep 0.1; done
  export LAB_URL="http://127.0.0.1:$(awk '/^ready/ { print $2 }' "$work/gateway.log")"
  grep -qs ready "$work/gateway.log" || { echo "THE SERVER DID NOT START" >&2; exit 3; }
  echo "server: a stand-in on Postgres $(psql "$LAB_DB_URL" -XAtc 'show server_version'). Supabase's own servers are run in CI."
fi
cd "${LAB_IN:-$here}"
# One at a time: some journeys change the whole server, as an outage does.
cargo test --locked "$@" -- --test-threads=1 ${LAB_OPEN_FAULTS:+--ignored}
