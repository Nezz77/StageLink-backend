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
source_db=$(preview_database "$api")
if [[ $(preview_database "$worker") != "$source_db" ]]; then
  printf '%s\n' 'The preview API and worker must use the same database for this drill.' >&2
  exit 1
fi

printf 'Checking the active preview database %s.\n' "$source_db"
docker exec -i "$postgres" bash -s -- --local-preview "$source_db" < "$script_dir/check-postgres-restore.sh"

if [[ $(preview_container api) != "$api" || $(preview_container worker) != "$worker" ||
      $(preview_container postgres) != "$postgres" ]]; then
  printf '%s\n' 'A preview service changed during the restore drill. Run it against the new release.' >&2
  exit 1
fi
printf 'The verified database is still in use by the preview API and worker.\n'
