#!/usr/bin/env bash
set -euo pipefail

# The default mode runs after migrations and tests finish in the CI database.
case "$#:${1:-}" in
  0:)
    source_db=stagelink_test
    if [[ ${POSTGRES_DB:-} != "$source_db" ]]; then
      printf '%s\n' 'This mode requires the StageLink CI database.' >&2
      exit 1
    fi
    ;;
  2:--local-preview)
    source_db=$2
    preview_database='^stagelink_(vercel|preview_[a-z][a-z0-9_]{0,44})$'
    if [[ ! $source_db =~ $preview_database || ! ${POSTGRES_DB:-} =~ $preview_database ]]; then
      printf '%s\n' 'This mode requires a StageLink preview database in the preview PostgreSQL container.' >&2
      exit 1
    fi
    ;;
  1:--neon-source)
    : "${STAGELINK_RESTORE_SOURCE_DATABASE:?Missing Neon database name}"
    : "${STAGELINK_RESTORE_SOURCE_HOST:?Missing direct Neon host}"
    : "${STAGELINK_RESTORE_SOURCE_USER:?Missing Neon user}"
    : "${STAGELINK_RESTORE_SOURCE_PASSWORD:?Missing Neon password}"
    source_db=$STAGELINK_RESTORE_SOURCE_DATABASE
    if [[ ! $STAGELINK_RESTORE_SOURCE_HOST =~ ^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$ || $STAGELINK_RESTORE_SOURCE_HOST == *-pooler.* ]]; then
      printf '%s\n' 'The Neon drill requires a direct Neon endpoint.' >&2
      exit 1
    fi
    ;;
  *)
    printf '%s\n' 'Usage: bash -s -- [--local-preview DATABASE | --neon-source]' >&2
    exit 1
    ;;
esac

if [[ ${POSTGRES_USER:-} != stagelink ]]; then
  printf '%s\n' 'The restore drill requires the StageLink PostgreSQL role.' >&2
  exit 1
fi

connection=(--host=/var/run/postgresql --username=stagelink --no-password)
local_connection() (
  export PGHOST=/var/run/postgresql PGUSER=stagelink
  exec "$@"
)

source_connection() (
  if [[ ${1:-} == --neon-source ]]; then
    shift
    export PGHOST=$STAGELINK_RESTORE_SOURCE_HOST PGPORT=5432
    export PGUSER=$STAGELINK_RESTORE_SOURCE_USER PGPASSWORD=$STAGELINK_RESTORE_SOURCE_PASSWORD
    export PGSSLMODE=verify-full PGSSLROOTCERT="$workdir/source-ca.pem" PGCHANNELBINDING=require PGCONNECT_TIMEOUT=15
    exec "$@"
  fi
  local_connection "$@"
)
source_args=()
if [[ ${1:-} == --neon-source ]]; then source_args=(--neon-source); fi
umask 077
workdir=$(mktemp -d /tmp/stagelink-postgres-restore.XXXXXXXX)
restore_db="stagelink_restore_${workdir##*.}_test"
created=false

cleanup() {
  local result=$?
  trap - EXIT
  if [[ $created == true ]] && ! dropdb "${connection[@]}" --maintenance-db=postgres "$restore_db"; then
    printf '%s\n' 'Could not remove the scratch restore database.' >&2
    result=1
  fi
  rm -f -- "$workdir/archive.dump" "$workdir/source-ca.pem" "$workdir/source.snapshot" "$workdir/restore.snapshot" || result=1
  rmdir -- "$workdir" || result=1
  exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ ${1:-} == --neon-source ]]; then
  : "${STAGELINK_RESTORE_CA_PEM:?Missing the deployed API certificate bundle}"
  printf '%s\n' "$STAGELINK_RESTORE_CA_PEM" > "$workdir/source-ca.pem"
  unset STAGELINK_RESTORE_CA_PEM
fi

snapshot() {
  local database=$1 capture_archive=$2
  shift 2
  STAGELINK_RESTORE_ARCHIVE="$workdir/archive.dump" \
    STAGELINK_RESTORE_DATABASE="$database" \
    "$@" psql --no-password --dbname="$database" -XAtq -v ON_ERROR_STOP=1 -v capture_archive="$capture_archive" <<'SQL'
BEGIN ISOLATION LEVEL REPEATABLE READ;
SET LOCAL TIME ZONE 'UTC';

-- Keep this transaction open while pg_dump imports its snapshot.
\if :capture_archive
SELECT pg_catalog.pg_export_snapshot() AS snapshot_id \gset
\setenv STAGELINK_RESTORE_SNAPSHOT :snapshot_id
\! pg_dump --no-password --dbname="$STAGELINK_RESTORE_DATABASE" --snapshot="$STAGELINK_RESTORE_SNAPSHOT" --format=custom --file="$STAGELINK_RESTORE_ARCHIVE"
\if :SHELL_ERROR
DO $$ BEGIN RAISE EXCEPTION 'Could not create the PostgreSQL restore archive'; END $$;
\endif
\endif

SELECT format(
  $query$SELECT %L, count(*), md5(coalesce(string_agg(fingerprint, '' ORDER BY fingerprint), ''))
    FROM (SELECT md5(to_jsonb(entry)::text) AS fingerprint FROM %I.%I AS entry) AS rows$query$,
  'table:' || tablename, schemaname, tablename)
FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename
\gexec

SELECT 'column', tbl.relname, attr.attname,
       jsonb_build_array(format_type(attr.atttypid, attr.atttypmod), attr.attnotnull,
         attr.attidentity, attr.attgenerated, pg_get_expr(def.adbin, def.adrelid),
         coll_ns.nspname, coll.collname)
FROM pg_attribute AS attr
JOIN pg_class AS tbl ON tbl.oid = attr.attrelid
JOIN pg_namespace AS ns ON ns.oid = tbl.relnamespace
LEFT JOIN pg_attrdef AS def ON def.adrelid = tbl.oid AND def.adnum = attr.attnum
LEFT JOIN pg_collation AS coll ON coll.oid = attr.attcollation
LEFT JOIN pg_namespace AS coll_ns ON coll_ns.oid = coll.collnamespace
WHERE ns.nspname = 'public' AND tbl.relkind IN ('r', 'p')
  AND attr.attnum > 0 AND NOT attr.attisdropped
ORDER BY tbl.relname, attr.attnum;

-- PostgreSQL can renumber enum positions when it restores the type. Compare the
-- ordered labels without comparing the implementation-specific sort values.
SELECT 'enum', typ.typname,
       coalesce(jsonb_agg(label.enumlabel ORDER BY label.enumsortorder)
         FILTER (WHERE label.oid IS NOT NULL), '[]'::jsonb)
FROM pg_type AS typ
JOIN pg_namespace AS ns ON ns.oid = typ.typnamespace
LEFT JOIN pg_enum AS label ON label.enumtypid = typ.oid
WHERE ns.nspname = 'public' AND typ.typtype = 'e'
GROUP BY typ.typname ORDER BY typ.typname;

SELECT format('SELECT %L, last_value, is_called FROM %I.%I',
  'sequence:' || sequencename, schemaname, sequencename)
FROM pg_sequences WHERE schemaname = 'public' ORDER BY sequencename
\gexec

SELECT 'constraint', tbl.relname, con.conname, con.convalidated, pg_get_constraintdef(con.oid)
FROM pg_constraint AS con
JOIN pg_class AS tbl ON tbl.oid = con.conrelid
JOIN pg_namespace AS ns ON ns.oid = tbl.relnamespace
WHERE ns.nspname = 'public' AND con.contype <> 'c' ORDER BY tbl.relname, con.conname;

-- Reparse CHECK expressions on empty temporary copies. Restore can change their
-- printed casts or parentheses while preserving their behavior.
WITH checks AS (
  SELECT con.oid, con.conname, tbl.relname, 'restore_check_' || con.oid AS scratch
  FROM pg_constraint AS con
  JOIN pg_class AS tbl ON tbl.oid = con.conrelid
  JOIN pg_namespace AS ns ON ns.oid = tbl.relnamespace
  WHERE ns.nspname = 'public' AND con.contype = 'c'
)
SELECT format('CREATE TEMP TABLE %I (LIKE public.%I) ON COMMIT DROP', scratch, relname),
       format('ALTER TABLE pg_temp.%I ADD CONSTRAINT %I %s', scratch, conname, pg_get_constraintdef(oid)),
       format($query$SELECT 'constraint', %L, conname, convalidated, pg_get_constraintdef(oid)
              FROM pg_constraint WHERE conrelid = %L::regclass AND conname = %L$query$,
              relname, 'pg_temp.' || scratch, conname)
FROM checks ORDER BY relname, conname
\gexec

SELECT 'index', tablename, indexname, indexdef
FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname;

SELECT 'trigger', tbl.relname, trg.tgname, trg.tgenabled, md5(pg_get_triggerdef(trg.oid))
FROM pg_trigger AS trg
JOIN pg_class AS tbl ON tbl.oid = trg.tgrelid
JOIN pg_namespace AS ns ON ns.oid = tbl.relnamespace
WHERE ns.nspname = 'public' AND NOT trg.tgisinternal ORDER BY tbl.relname, trg.tgname;

SELECT 'routine', p.proname, pg_get_function_identity_arguments(p.oid), md5(pg_get_functiondef(p.oid))
FROM pg_proc AS p
JOIN pg_namespace AS ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public' AND p.prokind IN ('f', 'p') ORDER BY p.proname, 3;

COMMIT;
SQL
}

migrations=$(source_connection "${source_args[@]}" psql --no-password --dbname="$source_db" -XAtq -v ON_ERROR_STOP=1 \
  -c 'SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')
if [[ $migrations -eq 0 ]]; then
  printf '%s\n' 'Run the StageLink migrations before the restore drill.' >&2
  exit 1
fi

snapshot "$source_db" true source_connection "${source_args[@]}" > "$workdir/source.snapshot"
createdb "${connection[@]}" --maintenance-db=postgres --template=template0 "$restore_db"
created=true
pg_restore "${connection[@]}" --dbname="$restore_db" --single-transaction --no-owner --no-privileges "$workdir/archive.dump"
snapshot "$restore_db" false local_connection > "$workdir/restore.snapshot"

if ! cmp -s "$workdir/source.snapshot" "$workdir/restore.snapshot"; then
  printf '%s\n' 'The restored PostgreSQL data or schema checks differ from the source.' >&2
  { diff -u "$workdir/source.snapshot" "$workdir/restore.snapshot" || true; } |
    awk -F '|' '
      /^[-+](table:|sequence:)/ { print substr($1, 2) }
      /^[-+]enum\|/ { print "enum:" $2 }
      /^[-+](column|constraint|index|trigger|routine)\|/ { print substr($1, 2) ":" $2 "." $3 }
    ' | sort -u >&2
  exit 1
fi
printf '%s\n' 'PostgreSQL restore matched table contents, columns, enums, sequences, constraints, indexes, triggers and routines.'
