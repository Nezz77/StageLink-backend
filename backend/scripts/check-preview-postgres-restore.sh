#!/usr/bin/env bash
set -euo pipefail

project=stagelink-local-vercel
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

preview_container() {
  local service=$1 details id actual_project actual_service running
  details=$(docker inspect --type container --format \
    '{{.Id}} {{index .Config.Labels "com.docker.compose.project"}} {{index .Config.Labels "com.docker.compose.service"}} {{.State.Running}}' \
    "$project-$service-1")
  read -r id actual_project actual_service running <<< "$details"
  if [[ $actual_project != "$project" || $actual_service != "$service" || $running != true ]]; then
    printf 'Could not verify the running preview %s container.\n' "$service" >&2
    return 1
  fi
  printf '%s\n' "$id"
}

preview_database() {
  docker exec -i "$1" node --input-type=module <<'NODE'
try {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== 'postgres' || (url.port && url.port !== '5432') ||
      !/^\/stagelink_(vercel|preview_[a-z][a-z0-9_]{0,44})$/.test(url.pathname)) {
    throw new Error();
  }
  console.log(url.pathname.slice(1));
} catch {
  console.error('Expected a StageLink preview database on the Compose PostgreSQL service.');
  process.exitCode = 1;
}
NODE
}

api=$(preview_container api)
worker=$(preview_container worker)
postgres=$(preview_container postgres)
case "${1:-}" in
  --neon)
    [[ $# -eq 1 ]]
    repo=$(cd -- "$script_dir/../.." && pwd)
    settings=$(node "$script_dir/preview-neon-restore-config.mjs" "$api" "$worker" "$repo/.env.local")
    printf '%s\n' 'Checking the active Neon database against a temporary Mac database.'
    ca_bundle=$(docker exec "$api" cat /etc/ssl/certs/ca-certificates.crt)
    [[ $ca_bundle == *'-----BEGIN CERTIFICATE-----'* ]]
    restore_container="stagelink-neon-restore-$(openssl rand -hex 6)"
    restore_network="$restore_container"
    restore_started=false
    cleanup_restore() {
      local result=$?
      trap - EXIT
      if [[ $restore_started == true ]]; then
        docker stop --time 5 "$restore_container" >/dev/null || result=1
      fi
      docker network rm "$restore_network" >/dev/null || result=1
      exit "$result"
    }
    docker network create "$restore_network" >/dev/null
    trap cleanup_restore EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    # This minor release handles attribute version metadata in the live database.
    POSTGRES_PASSWORD=$(openssl rand -hex 24) docker run -d --rm \
      --name "$restore_container" --network "$restore_network" \
      --tmpfs /var/lib/postgresql/data \
      --env POSTGRES_PASSWORD --env POSTGRES_USER=stagelink --env POSTGRES_DB=postgres \
      postgres:17.12-bookworm >/dev/null
    restore_started=true
    for ((attempt = 0; attempt < 30; attempt++)); do
      if docker exec "$restore_container" pg_isready -q -h 127.0.0.1 -U stagelink -d postgres; then break; fi
      sleep 1
    done
    docker exec "$restore_container" pg_isready -q -h 127.0.0.1 -U stagelink -d postgres
    {
      printf '%s\n' "$settings"
      printf '%s\n' "STAGELINK_RESTORE_CA_PEM=\$(cat <<'STAGELINK_CA_BUNDLE'"
      printf '%s\n' "$ca_bundle" STAGELINK_CA_BUNDLE ')'
      cat "$script_dir/check-postgres-restore.sh"
    } |
      docker exec -i "$restore_container" bash -s -- --neon-source
    unset settings
    ;;
  '')
    source_db=$(preview_database "$api")
    if [[ $(preview_database "$worker") != "$source_db" ]]; then
      printf '%s\n' 'The preview API and worker must use the same database for this drill.' >&2
      exit 1
    fi
    printf 'Checking the active preview database %s.\n' "$source_db"
    docker exec -i "$postgres" bash -s -- --local-preview "$source_db" < "$script_dir/check-postgres-restore.sh"
    ;;
  *)
    printf '%s\n' 'Usage: check-preview-postgres-restore.sh [--neon]' >&2
    exit 1
    ;;
esac

if [[ $(preview_container api) != "$api" || $(preview_container worker) != "$worker" ||
      $(preview_container postgres) != "$postgres" ]]; then
  printf '%s\n' 'A preview service changed during the restore drill. Run it against the new release.' >&2
  exit 1
fi
printf 'The verified database is still in use by the preview API and worker.\n'
